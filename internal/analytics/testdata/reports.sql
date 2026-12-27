CREATE TEMP TABLE orders(kp_tenant TEXT,kp_subject TEXT,kp_purpose TEXT,kp_revision TEXT, code TEXT, area TEXT, units INTEGER, price INTEGER, secret TEXT, archived INTEGER);
INSERT INTO orders VALUES
('east','maker','stock','v1','A','West',2,5,'omit',0),
('east','maker','stock','v1','B','West',4,4,'omit',0),
('east','maker','stock','v1','C','South',2,3,'omit',0),
('east','maker','stock','v1','hidden','West',4,4,'omit',1),
('other','maker','stock','v1','D','West',90,2,'omit',0),
('east','peer','stock','v1','E','West',90,2,'omit',0),
('east','maker','audit','v1','F','West',90,2,'omit',0),
('east','maker','stock','v0','G','West',90,2,'omit',0);
CREATE TEMP VIEW kp_report_orders AS SELECT * FROM orders WHERE archived=0;
CREATE TEMP TABLE sales(kp_tenant TEXT,kp_subject TEXT,kp_purpose TEXT,kp_revision TEXT, parent TEXT, units INTEGER);
INSERT INTO sales VALUES
('east','maker','stock','v1','A',1),('east','maker','stock','v1','A',2),
('east','maker','stock','v1','B',1),('east','maker','stock','v1','B',-10),
('other','maker','stock','v1','C',200),('east','peer','stock','v1','B',200),
('east','maker','audit','v1','A',200),('east','maker','stock','v0','A',200);
CREATE TEMP VIEW kp_report_sales AS SELECT * FROM sales;
