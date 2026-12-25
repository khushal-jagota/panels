"""Facts for the historical ts_0024 upgrade proof."""


def snapshot_facts(cols, query):
    return {
        "backend_snapshot_columns": cols("machine_backend_snapshots"),
        "backend_snapshot_rows": query("SELECT count(*) FROM machine_backend_snapshots")[0][0],
    }
