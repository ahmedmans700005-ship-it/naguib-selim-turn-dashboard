CREATE TABLE __chatgpt_connection_test_20261120 (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO __chatgpt_connection_test_20261120 (id, value) VALUES (1, 'write-read-ok');
SELECT id, value FROM __chatgpt_connection_test_20261120;
DROP TABLE __chatgpt_connection_test_20261120;