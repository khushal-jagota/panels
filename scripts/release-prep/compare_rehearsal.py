"""Compare the offline replay with its sanitized predecessor. Report counts only."""
import json
from pathlib import Path
import sqlite3
import sys

root = Path(sys.argv[1]).resolve(strict=True)
if [line.split(':')[0].strip() for line in Path('/proc/net/dev').read_text().splitlines()[2:]] != ['lo']:
    raise ValueError('Use a private network namespace')
if root.parent != Path(__file__).resolve().parents[2] / '.release-checks':
    raise ValueError('Expected an offline rehearsal')
db = sqlite3.connect((root / 'replay/planner.db').as_uri() + '?mode=ro', uri=True)
db.execute('ATTACH DATABASE ? AS old', ((root / 'data/planner.db').as_uri()+'?mode=ro',))
db.execute('PRAGMA temp_store=MEMORY')
db.execute('PRAGMA query_only=ON')
report = {}
def count(sql):
    return db.execute(sql).fetchone()[0]

def check(label, query):
    if count(query):
        raise ValueError(label)

for table in ['conversations', 'tickets', 'needs', 'notification_preferences', 'messages',
              'ticket_filed_files', 'ticket_filed_texts', 'managers', 'projects', 'machines']:
    columns = ','.join('"' + row[1] + '"' for row in db.execute('pragma old.table_info('+table+')')
                       if row[1] not in {'goal', 'repository_url', 'default_branch'})
    report[table] = count('SELECT count(*) FROM old.'+table)
    if report[table] != count('SELECT count(*) FROM main.'+table):
        raise ValueError(table+' count')
    check(table, f'SELECT EXISTS(SELECT {columns} FROM old.{table} EXCEPT SELECT {columns} FROM main.{table})')
check('account', 'SELECT count(*) FROM conversations WHERE account_id IS NOT backend_key')
check('trigger', "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='signal_source_conversations_update')")
check('goals', """SELECT count(*) FROM old.managers o JOIN main.managers m USING(id)
WHERE CASE WHEN trim(o.goal,char(9,10,13,32))='' THEN m.unwritten_frame<>''
ELSE substr(m.unwritten_frame,-length(o.goal)) IS NOT o.goal END""")
check('repositories', """SELECT count(*) FROM old.projects p LEFT JOIN project_repositories r ON p.id=r.project_id
WHERE p.repository_url IS NOT NULL AND (r.id IS NULL OR r.default_branch IS NOT p.default_branch
OR r.ticket_use<>'main' OR r.repository_url IS NULL)""")
check('credentials', """SELECT EXISTS(SELECT id, name, auth_kind, revision, encryption_context, nonce, ciphertext
FROM old.credentials EXCEPT SELECT key_id,name,auth_kind,revision,encryption_context,nonce,ciphertext
FROM connection_keys JOIN connection_keys_to_move USING(key_id))""")
check('foreign keys','SELECT count(*) FROM pragma_foreign_key_check')
for table in ['connection_keys_to_move','project_repositories','command_approvals','manager_schedules','agent_launch_tokens']:
    report[table] = count('SELECT count(*) FROM '+table)
report['schema'] = count('SELECT version_num FROM main.alembic_version')
print(json.dumps(report))
