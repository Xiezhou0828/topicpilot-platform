"""Integration coverage against a separately provisioned, empty local PostgreSQL."""

import os
from datetime import date
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from test_stock_master_batch_preflight import bundle

from topicpilot_api.stock_master_batch_writer import BatchConflict, apply_master_batch

DAY = date(2099, 1, 5)


@pytest.fixture
def engine():
    dsn = os.getenv("TOPICPILOT_TEST_MASTER_BATCH_DSN")
    if not dsn:
        pytest.skip("an isolated PostgreSQL test database is required")
    url = make_url(dsn)
    assert url.host == "127.0.0.1" and url.database == "topicpilot_v20_rehearsal"
    db = create_engine(url)
    try:
        with db.begin() as conn:
            assert conn.exec_driver_sql(
                "SELECT to_regclass('public.v20_isolated_test') IS NOT NULL"
            ).scalar_one()
            conn.exec_driver_sql("DELETE FROM topicpilot.security_identities")
            conn.exec_driver_sql("DELETE FROM topicpilot.instruments")
        yield db
    finally:
        db.dispose()


def count(engine, table):
    assert table in {"instruments", "security_identities"}
    with engine.connect() as conn:
        return conn.exec_driver_sql(f"SELECT count(*) FROM topicpilot.{table}").scalar_one()


def test_atomic_insert_and_idempotent_replay(engine, tmp_path):
    pin = bundle(tmp_path)
    assert apply_master_batch(engine, tmp_path, pin, DAY)["masterRows"] == 1
    assert apply_master_batch(engine, tmp_path, pin, DAY)["status"] == "ALREADY_VERIFIED"
    assert count(engine, "security_identities") == 1
    with engine.connect() as conn:
        query = "SELECT count(*) FROM topicpilot.instruments WHERE valid_from < :day"
        assert conn.execute(text(query), {"day": DAY}).scalar_one() == 0


def test_failed_alias_write_rolls_back_master(engine, tmp_path):
    pin = bundle(tmp_path)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "ALTER TABLE topicpilot.security_identities ADD CONSTRAINT test_fail_isin "
            "CHECK (identifier_namespace <> 'ISIN')"
        )
    try:
        with pytest.raises(IntegrityError):
            apply_master_batch(engine, tmp_path, pin, DAY)
        assert count(engine, "instruments") == count(engine, "security_identities") == 0
    finally:
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "ALTER TABLE topicpilot.security_identities DROP CONSTRAINT test_fail_isin"
            )


def test_identity_collision_never_overwrites(engine, tmp_path):
    pin = bundle(tmp_path)
    with engine.begin() as conn:
        conn.execute(
            text("""
            INSERT INTO topicpilot.instruments
              (id, market_id, instrument_code, name, instrument_type, currency)
            SELECT :id, id, '9999', 'Other company', 'EQUITY', 'TWD'
            FROM topicpilot.markets WHERE code = 'TWO'
        """),
            {"id": uuid4()},
        )
    with pytest.raises(BatchConflict, match="COLLISION"):
        apply_master_batch(engine, tmp_path, pin, DAY)
    assert count(engine, "instruments") == 1
    assert count(engine, "security_identities") == 0
