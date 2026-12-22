"""Emit the redacted read-only Production inventory check; never connects itself."""

from __future__ import annotations

import argparse
from pathlib import Path

from .reference_data.bootstrap import canonical_instrument_id
from .stock_master_batch_preflight import _read_verified_master


def inventory_query(folder: Path, expected_manifest_sha: str) -> str:
    """Bind queries to the exact reviewed batch and return counts instead of records."""
    receipt, rows, _ = _read_verified_master(folder, expected_manifest_sha)
    # Stock codes, markets, and ISINs are strictly validated before interpolation.
    entries = ",\n".join(
        f"  ('{r['market']}', '{r['code']}', '{r['ISIN']}', "
        f"'{canonical_instrument_id(r['market'], r['code'])}'::uuid)"
        for r in rows
    )
    return f"""BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '20s';
WITH candidate(market, code, isin, proposed_id) AS (VALUES
{entries}
), hits AS (
    SELECT c.market, c.code,
      EXISTS (
        SELECT 1 FROM topicpilot.markets m WHERE m.code = c.market AND m.is_active
          AND (m.valid_from IS NULL OR m.valid_from <= CURRENT_DATE)
          AND (m.valid_to IS NULL OR m.valid_to >= CURRENT_DATE)
      ) AS market_available,
      EXISTS (
        SELECT 1 FROM topicpilot.instruments i WHERE i.instrument_code = c.code
      ) AS code_occupied,
      EXISTS (
        SELECT 1 FROM topicpilot.instruments i WHERE i.id = c.proposed_id
      ) AS id_occupied,
      EXISTS (
        SELECT 1 FROM topicpilot.security_identities s WHERE s.identifier_namespace = 'ISIN'
          AND (s.identifier_value = c.isin OR s.instrument_id = c.proposed_id)
      ) AS isin_occupied
    FROM candidate c
), totals AS (
    SELECT count(*) AS rows_checked,
           count(*) FILTER (WHERE NOT market_available) AS market_missing,
           count(*) FILTER (WHERE code_occupied) AS occupied_codes,
           count(*) FILTER (WHERE id_occupied) AS occupied_ids,
           count(*) FILTER (WHERE isin_occupied) AS occupied_isins,
           count(*) FILTER (WHERE code_occupied OR id_occupied OR isin_occupied) AS conflicts
    FROM hits
)
SELECT json_build_object(
    'manifestSha256', '{expected_manifest_sha}',
    'asOf', transaction_timestamp(),
    'readOnly', current_setting('transaction_read_only') = 'on',
    'schemaHeads', (SELECT json_agg(version_num ORDER BY version_num) FROM public.alembic_version),
    'expectedRows', {receipt["rows"]},
    'observedRows', rows_checked,
    'marketMissing', market_missing,
    'occupiedCodes', occupied_codes,
    'occupiedIds', occupied_ids,
    'occupiedIsins', occupied_isins,
    'conflicts', conflicts
) AS stock_master_readback
FROM totals;
ROLLBACK;
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--expected-manifest-sha", required=True)
    args = parser.parse_args()
    print(inventory_query(args.folder, args.expected_manifest_sha), end="")


if __name__ == "__main__":
    main()
