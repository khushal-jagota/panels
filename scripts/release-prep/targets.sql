-- Chief, every Manager, and the five largest Ticket conversations by original event payload bytes.
SELECT json_object('kind','chief','id','chief','conversation_id',conversation_id) FROM agents WHERE agent_key IN ('chief_of_staff','manager_chief');
SELECT json_object('kind','manager','id',m.id,'title',m.title,'conversation_id',a.conversation_id)
FROM managers m LEFT JOIN agents a ON a.agent_key='manager_'||m.id WHERE m.id<>'chief'
ORDER BY a.conversation_id IS NULL, m.settled, m.created_at;
SELECT json_object('kind','ticket','id',t.id,'conversation_id',t.conversation_id,'payload_bytes',s.bytes) FROM tickets t JOIN (SELECT conversation_id, SUM(CASE WHEN kind='tool_call_finished' THEN coalesce(json_extract(payload,'$.detail.zstd'),octet_length(payload)) ELSE octet_length(payload) END) AS bytes FROM conversation_events GROUP BY conversation_id) s ON s.conversation_id=t.conversation_id ORDER BY s.bytes DESC LIMIT 5;
