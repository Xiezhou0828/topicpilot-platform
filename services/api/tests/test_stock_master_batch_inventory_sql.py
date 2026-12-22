from test_stock_master_batch_preflight import bundle

from topicpilot_api.stock_master_batch_inventory_sql import inventory_query


def test_query_is_scoped_and_read_only(tmp_path):
    pin = bundle(tmp_path)
    sql = inventory_query(tmp_path, pin)
    assert sql.startswith("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;")
    assert sql.rstrip().endswith("ROLLBACK;")
    assert pin in sql and "'9999'" in sql and "'KY0000000001'" in sql
    assert "Synthetic Fixture" not in sql
    assert "'expectedRows', 1" in sql
    assert "instrument_topic_relations" not in sql
