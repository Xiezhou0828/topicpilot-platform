"""Portable scheduler loop and one-shot execution modes."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from datetime import time as clock_time

from .collector import LiveCollector
from .config import LiveRuntimeConfig
from .logging import log_event
from .session import MarketSessionClock, SessionState


def decide_runtime_mode(
    session_clock: MarketSessionClock,
    post_close_start: str | clock_time,
    now: datetime | None = None,
) -> str:
    """Resolve one normal runtime mode from the frozen trigger contract."""

    status = session_clock.status(now)
    if status.state == SessionState.OPEN:
        return "INTRADAY"
    if status.reason != "OUTSIDE_SESSION":
        return "WAIT"
    threshold = (
        clock_time.fromisoformat(post_close_start)
        if isinstance(post_close_start, str)
        else post_close_start
    )
    return "POST_CLOSE" if status.local_time.time() >= threshold else "WAIT"


class LiveScheduler:
    """Run the same collector from a service, cron, Task Scheduler, or worker."""

    def __init__(
        self,
        collector: LiveCollector,
        config: LiveRuntimeConfig,
        *,
        clock: Callable[[], datetime] | None = None,
        sleep: Callable[[float], None] = time.sleep,
        logger: logging.Logger | None = None,
        worker: object | None = None,
        post_close_runner: Callable[[], object] | None = None,
        optional_market_runner: Callable[[date], bool] | None = None,
        tpex_daily_aggregate_runner: Callable[[date], bool] | None = None,
    ):
        self.collector = collector
        self.config = config
        self.clock = clock or (lambda: datetime.now(timezone.utc))  # noqa: UP017
        self.sleep = sleep
        self.logger = logger or logging.getLogger("topicpilot.live.scheduler")
        self.worker = worker
        self.post_close_runner = post_close_runner
        self.optional_market_runner = optional_market_runner
        self.tpex_daily_aggregate_runner = tpex_daily_aggregate_runner
        self.post_close_start = clock_time.fromisoformat(config.post_close_start)
        self.session_clock = MarketSessionClock(
            config.timezone_name,
            config.session_open,
            config.session_close,
            config.closed_dates,
        )

    def decide(self, now: datetime | None = None) -> str:
        return decide_runtime_mode(
            self.session_clock,
            self.post_close_start,
            now or self.clock(),
        )

    def run_once(self, mode: str = "AUTO", *, enforce_session: bool = True):
        normalized = mode.upper()
        if normalized == "AUTO":
            normalized = self.decide()
        if normalized == "WAIT":
            log_event(self.logger, "scheduler_wait", reason="MARKET_NOT_OPEN_OR_POST_CLOSE_WINDOW")
            return None
        if normalized not in {"INTRADAY", "POST_CLOSE"}:
            raise ValueError("mode must be AUTO, INTRADAY, or POST_CLOSE")
        if normalized == "POST_CLOSE" and self.post_close_runner is not None:
            return self.post_close_runner()
        return self.collector.run_once(
            run_type=normalized,
            enforce_session=enforce_session and normalized == "INTRADAY",
        )

    def run_forever(self, stop_event: threading.Event | None = None) -> None:
        event = stop_event or threading.Event()
        completed_post_close_date = None
        tracking_refresh_date = None
        optional_market_date = None
        optional_market_pending = False
        optional_market_attempted = False
        tpex_pending = False
        tpex_next_attempt: datetime | None = None
        worker_started = False
        try:
            while not event.is_set():
                mode = self.decide()
                if mode == "POST_CLOSE":
                    if worker_started:
                        self.worker.stop()
                        worker_started = False
                    local_date = self.session_clock.status(self.clock()).local_time.date()
                    if completed_post_close_date != local_date:
                        log_event(
                            self.logger,
                            "post_close_scheduled_trigger",
                            schedulerDate=local_date.isoformat(),
                            timezone=self.config.timezone_name,
                            postCloseStart=self.config.post_close_start,
                            executionMode="SCHEDULED",
                        )
                        try:
                            result = self.run_once("POST_CLOSE", enforce_session=False)
                        except Exception as exc:
                            error_code = getattr(exc, "code", type(exc).__name__)
                            log_event(
                                self.logger,
                                "post_close_run_failed",
                                errorCode=error_code,
                            )
                            # Keep the worker alive after a run-level failure.
                            # A restarted process must inspect the existing
                            # date-keyed run before it can start another one.
                        else:
                            run_status = getattr(result, "status", None)
                            log_event(
                                self.logger,
                                "post_close_scheduled_complete",
                                schedulerDate=local_date.isoformat(),
                                targetDate=(
                                    result.target_date.isoformat()
                                    if getattr(result, "target_date", None)
                                    else None
                                ),
                                status=run_status,
                                reasonCodes=list(getattr(result, "reason_codes", ())),
                                executionMode="SCHEDULED",
                            )
                            # The scheduler owns wake-up timing only.  A
                            # terminal receipt owns the business outcome, so
                            # deadline and closed-failure states must stop the
                            # ordinary same-day retry loop as well.
                            if result is None or run_status in {
                                None,
                                "SUCCESS",
                                "MARKET_CLOSED",
                                "DEADLINE_EXCEEDED",
                                "FAILED_CLOSED",
                            }:
                                self._refresh_tracking()
                                completed_post_close_date = local_date
                                optional_market_date = local_date
                                optional_market_attempted = False
                                optional_market_pending = (
                                    run_status == "SUCCESS"
                                    and getattr(result, "target_date", local_date) == local_date
                                )
                                tpex_pending = optional_market_pending
                                tpex_next_attempt = None
                            else:
                                log_event(
                                    self.logger,
                                    "post_close_retry_pending",
                                    status=run_status,
                                )
                    if (
                        self.tpex_daily_aggregate_runner is not None
                        and tpex_pending
                        and optional_market_date == local_date
                    ):
                        stamp = self.session_clock.status(self.clock()).local_time
                        target = clock_time.fromisoformat(self.config.tpex_daily_aggregate_target)
                        deadline = clock_time.fromisoformat(self.config.late_data_hard_deadline)
                        if stamp.time() > deadline:
                            tpex_pending = False
                            log_event(
                                self.logger, "post_close_tpex_aggregate_deadline",
                                targetDate=local_date.isoformat(),
                            )
                        elif stamp.time() >= target and (
                            tpex_next_attempt is None or stamp >= tpex_next_attempt
                        ):
                            # One provider attempt per interval; never block the
                            # worker in a sleep or repeat the price workflow.
                            tpex_next_attempt = stamp + timedelta(minutes=5)
                            try:
                                tpex_pending = not self.tpex_daily_aggregate_runner(local_date)
                            except Exception as exc:
                                log_event(
                                    self.logger, "post_close_tpex_aggregate_failed",
                                    targetDate=local_date.isoformat(),
                                    errorCode=getattr(exc, "code", type(exc).__name__),
                                )
                    if (
                        self.optional_market_runner is not None
                        and optional_market_pending
                        and optional_market_date == local_date
                    ):
                        current = self.session_clock.status(self.clock()).local_time.time()
                        target = clock_time.fromisoformat(self.config.late_data_target)
                        deadline = clock_time.fromisoformat(self.config.late_data_hard_deadline)
                        if current > deadline:
                            optional_market_pending = False
                            log_event(
                                self.logger,
                                "post_close_optional_market_deadline",
                                targetDate=local_date.isoformat(),
                            )
                        elif not optional_market_attempted or current >= target:
                            optional_market_attempted = True
                            try:
                                optional_market_pending = not self.optional_market_runner(
                                    local_date
                                )
                            except Exception as exc:
                                log_event(
                                    self.logger,
                                    "post_close_optional_market_failed",
                                    targetDate=local_date.isoformat(),
                                    errorCode=getattr(exc, "code", type(exc).__name__),
                                )
                elif mode == "INTRADAY":
                    if not worker_started and self.worker is not None:
                        self.worker.start()
                        worker_started = True
                    local_date = self.session_clock.status(self.clock()).local_time.date()
                    if tracking_refresh_date != local_date and self._refresh_tracking():
                        tracking_refresh_date = local_date
                    self.run_once("INTRADAY")
                else:
                    if worker_started:
                        self.worker.stop()
                        worker_started = False
                    log_event(self.logger, "scheduler_wait", reason="MARKET_CLOSED")
                event.wait(self.config.poll_interval_seconds)
        finally:
            if worker_started and self.worker is not None:
                self.worker.stop()

    def _refresh_tracking(self) -> bool:
        refresh = getattr(self.collector.repository, "refresh_tracking_universe", None)
        if not callable(refresh):
            return True
        session = getattr(self.collector.repository, "session", None)
        try:
            count = refresh(now=self.clock())
            commit = getattr(session, "commit", None)
            if callable(commit):
                commit()
        except Exception as exc:
            rollback = getattr(session, "rollback", None)
            if callable(rollback):
                try:
                    rollback()
                except Exception as rollback_exc:
                    log_event(
                        self.logger,
                        "tracking_universe_rollback_failed",
                        errorCode=getattr(rollback_exc, "code", type(rollback_exc).__name__),
                    )
            log_event(
                self.logger,
                "tracking_universe_refresh_failed",
                errorCode=getattr(exc, "code", type(exc).__name__),
            )
            return False
        log_event(self.logger, "tracking_universe_refreshed", instrumentCount=count)
        return True


__all__ = ["LiveScheduler", "decide_runtime_mode"]
