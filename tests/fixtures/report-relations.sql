CREATE TEMP TABLE teams (kp_tenant TEXT, kp_subject TEXT, kp_purpose TEXT, kp_revision TEXT, "teamId" TEXT, name TEXT, note TEXT, archived INTEGER);
INSERT INTO teams VALUES
('north','maker','stock','v1','T1','Alpha','hidden',0),
('north','maker','stock','v1','T2','Beta','hidden',0),
('north','peer','stock','v1','T3','Elsewhere','hidden',0),
('north','maker','stock','v1','T4','Archived','hidden',1),
('south','maker','stock','v1','T1','South','hidden',0);
CREATE TEMP VIEW kp_report_teams AS SELECT * FROM teams WHERE archived=0;
CREATE TEMP TABLE members (kp_tenant TEXT, kp_subject TEXT, kp_purpose TEXT, kp_revision TEXT, "memberId" TEXT, name TEXT, team TEXT);
INSERT INTO members VALUES
('north','maker','stock','v1','M1','A','T1'),
('north','maker','stock','v1','M2','B','T1'),
('north','maker','stock','v1','M3','C','T3'),
('north','maker','stock','v1','M4','D','T4'),
('north','maker','stock','v1','M5','E',NULL),
('north','peer','stock','v1','M6','Other actor','T2'),
('north','maker','audit','v1','M7','Other purpose','T2'),
('north','maker','stock','v0','M8','Other grants','T2');
CREATE TEMP VIEW kp_report_members AS SELECT * FROM members;
