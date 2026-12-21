PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE schema_version (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  );
INSERT INTO schema_version VALUES(1,3);
CREATE TABLE facts (
    seq         INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL,
    object_type TEXT,
    object_id   TEXT,
    payload     TEXT NOT NULL,
    cause       TEXT NOT NULL,
    time        INTEGER NOT NULL
  );
INSERT INTO facts VALUES(1,'object.put','task','t1','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"first task: do the work","time":1000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":1000,"updatedAt":1000,"createdOrder":1,"reason":"waiting for a place in queue \"q\"","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}}','"tasks:open"',1000);
INSERT INTO facts VALUES(2,'object.put','task','t1','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"first task: do the work","time":1000},{"text":"a reply with ünïcödé and \"quotes\"","time":2000,"sender":{"type":"person"}}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":1000,"updatedAt":2000,"reviewSeries":1,"createdOrder":1,"reason":"waiting for a place in queue \"q\"","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}],"unworked":true}}','"tasks:reply"',2000);
INSERT INTO facts VALUES(3,'object.put','task','t1','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"first task: do the work","time":1000},{"text":"a reply with ünïcödé and \"quotes\"","time":2000,"sender":{"type":"person"}},{"text":"a third message","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":1000,"updatedAt":3000,"reviewSeries":2,"createdOrder":1,"reason":"waiting for a place in queue \"q\"","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}],"unworked":true}}','"tasks:reply"',3000);
INSERT INTO facts VALUES(4,'object.put','task','t2','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":["t1"],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"second task","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":3000,"updatedAt":3000,"createdOrder":2,"reason":"waiting for tasks: t1","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}}','"tasks:open"',3000);
INSERT INTO facts VALUES(5,'object.put','task','t3','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c2","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"closed task","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":3000,"updatedAt":3000,"createdOrder":3,"reason":"waiting for a place in queue \"q\"","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}}','"tasks:open"',3000);
INSERT INTO facts VALUES(6,'object.put','task','t3','{"data":{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c2","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"closed","messages":[{"text":"closed task","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":3000,"updatedAt":4000,"createdOrder":3,"chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}}','"tasks:closed"',4000);
CREATE TABLE appends (
    idempotency_key TEXT PRIMARY KEY,
    first_seq       INTEGER NOT NULL,
    last_seq        INTEGER NOT NULL
  );
CREATE TABLE objects (
    type    TEXT NOT NULL,
    id      TEXT NOT NULL,
    data    TEXT NOT NULL,
    version INTEGER NOT NULL,
    cause   TEXT NOT NULL,
    time    INTEGER NOT NULL,
    PRIMARY KEY (type, id)
  );
INSERT INTO objects VALUES('task','t1','{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"first task: do the work","time":1000},{"text":"a reply with ünïcödé and \"quotes\"","time":2000,"sender":{"type":"person"}},{"text":"a third message","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":1000,"updatedAt":3000,"reviewSeries":2,"createdOrder":1,"reason":"waiting for a place in queue \"q\"","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}],"unworked":true}',3,'"tasks:reply"',3000);
INSERT INTO objects VALUES('task','t2','{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c1","after":["t1"],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"queued","messages":[{"text":"second task","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":3000,"updatedAt":3000,"createdOrder":2,"reason":"waiting for tasks: t1","chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}',1,'"tasks:open"',3000);
INSERT INTO objects VALUES('task','t3','{"ownerType":"project","ownerId":"p1","openerType":"chat","openerId":"c2","after":[],"start":null,"queue":"q","checks":[],"doneBy":"accept","openerAuthorised":false,"state":"closed","messages":[{"text":"closed task","time":3000}],"head":0,"checked":-1,"merged":-1,"fails":0,"waived":[],"accepted":false,"prepareRun":0,"createdAt":3000,"updatedAt":4000,"createdOrder":3,"chain":[{"kind":"code","doer":"agent","queue":"q","brief":"work.md","changes":true,"reviews":false},{"kind":"check","doer":"exec","commands":[],"changes":false,"reviews":false}]}',2,'"tasks:closed"',4000);
CREATE INDEX facts_by_object
    ON facts (object_type, object_id, seq);
CREATE INDEX facts_by_kind
    ON facts (kind, seq);
COMMIT;
