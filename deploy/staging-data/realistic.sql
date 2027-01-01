-- Only synthetic IDs and values. The run key here is the same one used for this rehearsal.
BEGIN;
SET LOCAL session_replication_role=replica;
CREATE TEMP TABLE fixture AS
 SELECT n, gen_random_uuid() club, gen_random_uuid() coach, gen_random_uuid() custom_id,
        gen_random_uuid() training, gen_random_uuid() image, gen_random_uuid() document
 FROM generate_series(1,3) n;
INSERT INTO clubs(id,name,training_time,training_dates,player_fields)
 SELECT club,'Клуб '||n,CASE WHEN n=1 THEN NULL WHEN n=2 THEN '' ELSE '18:30' END,
        ARRAY['2026-03-02'],ARRAY['rank','jerseyNumber'] FROM fixture;
UPDATE clubs SET reminder_day=28, reminder_hour=23, reminder_minute=59,
  overdue_day=1, overdue_hour=0, overdue_minute=0, training_weekdays=ARRAY[1,7],
  training_duration_minutes=1440, default_online_training_credits=999;
INSERT INTO coach_groups(id,club_id,name,updated_at,training_date_times)
 SELECT coach,club,'Отбор '||n,now(),'{"2026-03-02":"","2026-03-03":"23:59"}' FROM fixture;
INSERT INTO admin_notifications(id,club_id,coach_group_id,type,title,body)
 SELECT 'weekly-birthdays:'||coach||':2026-03-02',club,coach,'weekly_birthdays','Демо','Демо' FROM fixture
 UNION ALL SELECT 'daily-birthdays:club:'||club||':2026-03-02',club,NULL,'daily_birthdays','Демо','Демо' FROM fixture;
INSERT INTO club_custom_training_groups(id,club_id,name,coach_group_id,updated_at)
 SELECT custom_id,club,'Група '||n,coach,now() FROM fixture;
INSERT INTO club_training_schedule_groups(id,club_id,name,updated_at)
 SELECT training,club,'Състав '||n,now() FROM fixture;
CREATE TEMP TABLE roster AS
 SELECT f.*, i, gen_random_uuid() player FROM fixture f CROSS JOIN generate_series(1,100) i;
INSERT INTO players(id,club_id,full_name,jersey_number,team_group,coach_note,parent_phone,player_phone,
                    birth_date,updated_at,report_activity)
 SELECT player,club,CASE WHEN i IN (1,2) AND n=1 THEN
        CASE WHEN length(pg_temp.candidate('Иван Иванов',player,0))<12 THEN pg_temp.candidate('Иван Иванов',player,0)
             WHEN length(pg_temp.candidate('Мария Петрова',player,0)) BETWEEN 12 AND 18 THEN pg_temp.candidate('Мария Петрова',player,0)
             ELSE pg_temp.candidate('Иван Александров Иванов',player,0) END
                         WHEN i BETWEEN 6 AND 12 THEN
           (ARRAY['Играч 1','Тест Демо','Играч Клуб','Test Admin','Иван П.','Никола Иван','Петър Отбор'])[i-5]
                         WHEN i<=5 THEN 'Иван Иванов' ELSE 'Мария Петрова' END,
        (1+(i-1)%99)::text,2015,CASE WHEN i=1 THEN NULL WHEN i=2 THEN '' ELSE U&'А\2028Б\2029В' END,
        CASE WHEN i=1 THEN '' ELSE '+359 888 123 456' END,NULL,'2015-02-01',now(),
        '[{"from":"2026-03","until":null,"billingStart":true}]' FROM roster;
INSERT INTO cards(id,"cardCode","playerId","isActive","createdAt")
 SELECT gen_random_uuid()::text,'SAMPLE'||n||'-'||i,player,true,now() FROM roster;
INSERT INTO payment_logs(player_id,paid_for,paid_at,amount,currency,recorded_by,finance_club_id)
 SELECT player,'2026-03-01','2026-03-02',50,'EUR',(ARRAY['admin','member','irispay'])[1+i%3],club FROM roster;
INSERT INTO payment_waivers(player_id,waived_for,created_by,updated_at)
 SELECT player,'2026-04-01',CASE WHEN i=1 THEN 'admin' ELSE 'coach' END,now() FROM roster WHERE i<=2;
INSERT INTO cron_job_runs(job_name,run_year,run_month)
 SELECT 'monthly_status_rollover:'||club,2026,3 FROM fixture
 UNION ALL SELECT 'monthly_status_rollover',2026,2;
INSERT INTO club_finance_categories(club_id,name,color)
 SELECT club,'Такса','#123456' FROM fixture;
UPDATE club_finance_categories SET sort_order=888123456, expense_sort_order=-1, revenue_sort_order=0;
INSERT INTO club_finance_entries(club_id,category_id,kind,amount,payment_reference,player_name,description)
 SELECT p.club_id,c.id,'revenue',l.amount,l.id,p.full_name,'Демо'
 FROM payment_logs l JOIN players p ON p.id=l.player_id JOIN club_finance_categories c ON c.club_id=p.club_id;
INSERT INTO sent_messages(sender_user_id,audience,body,club_ids,recipient_count)
 SELECT 'env-admin','players','Демо',ARRAY[club],100 FROM fixture;
INSERT INTO sent_message_recipients(message_id,player_id,player_name)
 SELECT m.id,p.id,p.full_name FROM players p JOIN sent_messages m ON p.club_id=m.club_ids[1];
UPDATE sent_message_recipients SET player_id=NULL WHERE player_id IN (SELECT player FROM roster WHERE i=3);
INSERT INTO training_sessions(id,club_id,scope_type,scope_key,scope_id,team_group,occurrence_key,training_date,
                              training_time,updated_at,note)
 SELECT s,club,kind,scope||CASE WHEN j IN (6,7) THEN ':session:'||s ELSE '' END,
        scope_id,CASE WHEN kind='teamGroup' THEN 2015 END,CASE WHEN kind='coachGroup' THEN s::text ELSE '' END,
        date '2026-03-02'+j,CASE WHEN j=1 THEN NULL ELSE '18:30' END,now(),CASE WHEN j=1 THEN '' END
 FROM fixture CROSS JOIN LATERAL (VALUES
   (1,'club','club',NULL::uuid),(2,'teamGroup','team_group:2015',NULL::uuid),
   (3,'trainingGroup','training_group:'||training,training),(4,'coachGroup','coach_group:'||coach,coach),
   (5,'customGroup','custom_group:'||custom_id,custom_id),(6,'customGroup','custom_group:'||custom_id,custom_id),
   (7,'coachGroup','coach_group:'||coach,coach)
 ) t(j,kind,scope,scope_id) CROSS JOIN LATERAL (SELECT gen_random_uuid() s WHERE j>0) sid;
INSERT INTO training_session_players(training_session_id,player_id,player_name,team_group,present,
                                    attendance_recorded,reason_code,updated_at)
 SELECT s.id,p.id,p.full_name,p.team_group,s.scope_type<>'customGroup',true,
        CASE WHEN s.scope_type='customGroup' THEN 'limited_event' END,now()
 FROM training_sessions s JOIN players p ON p.club_id=s.club_id;
INSERT INTO attendance_memberships(player_id,scope_key,joined_at)
 SELECT player,'coach_group:'||coach,now() FROM roster;
INSERT INTO training_notes(club_id,scope_key,training_date,note,created_by_user_id,updated_at)
 SELECT club_id,scope_key,training_date,'Демо','coach-group:'||scope_id,now()
 FROM training_sessions WHERE scope_type='coachGroup';
INSERT INTO training_plan_categories(club_id,name,name_key)
 SELECT club,'Загрявка','загрявка' FROM fixture;
INSERT INTO training_images(id,club_id,bytes,sha256)
 SELECT image,club,bytes,encode(sha256(bytes),'hex')
 FROM fixture CROSS JOIN LATERAL (SELECT pg_temp.picture(gen_random_uuid(),decode('FIXTURE_JPEG','hex')) bytes
                                  WHERE n>0) data;
INSERT INTO training_plan_documents(id,club_id,title,owner_id,origin_key,content,updated_at)
 SELECT document,club,'Демо','coach-group:'||coach,'private',
        jsonb_build_object('version',1,'session',jsonb_build_object('title','Демо'),
          'sections',jsonb_build_array(jsonb_build_object('drawing',jsonb_build_object(
            'sourceId',gen_random_uuid(),'title','Демо','layout',jsonb_build_object('version',2,
            'background',jsonb_build_object('src','/api/admin/clubs/'||club||'/training-plans/images/'||image)))))),
        now() FROM fixture;
INSERT INTO training_document_images(document_id,club_id,image_id)
 SELECT document,club,image FROM fixture;
INSERT INTO player_report_archives(id,club_id,coach_group_ids,custom_group_ids,report)
 SELECT a,club,ARRAY[coach],ARRAY[custom_id],jsonb_build_object('id',a,'fullName','Иван Архивов',
        'isActive',false,'isDeleted',true,'teamGroup',2015,'paymentWorkflow','calendar_month',
        'reportActivity',jsonb_build_array(jsonb_build_object('from','2026-01','until','2026-03')),
        'paymentLogs',jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'amount','50.00','currency','EUR',
        'paidFor','2026-03-01T00:00:00.000Z','paidAt','2026-03-02T00:00:00.000Z')),'paymentWaivers','[]'::jsonb)
 FROM fixture CROSS JOIN LATERAL (SELECT gen_random_uuid() a WHERE n>0) archive;
UPDATE players SET weight=359881234567, coach_note=(SELECT string_agg(md5(i::text),'')
  FROM generate_series(1,125) i) WHERE id=(SELECT player FROM roster LIMIT 1);
UPDATE players SET team_group=9999,weight=0.25,jersey_number='099',remaining_training_credits=888123456
 WHERE id IN (SELECT player FROM roster WHERE i=13);
INSERT INTO player_notifications(id,"playerId",type,title,body)
 SELECT gen_random_uuid(),player,'birthday','Демо','Демо' FROM roster;
INSERT INTO sent_messages(sender_user_id,audience,body,club_ids,coach_group_ids,recipient_count)
 SELECT 'env-admin','coaches','Демо',ARRAY[club],CASE WHEN n=1 THEN ARRAY[coach] ELSE '{}' END,1 FROM fixture;
INSERT INTO club_training_plan_subscriptions(club_id) SELECT club FROM fixture;
INSERT INTO club_subscriptions(club_id,mode,first_billing_month,updated_at)
 SELECT club,'paid','2026-03',now() FROM fixture;
INSERT INTO club_subscription_payments(id,club_id,paid_on,total,created_by)
 SELECT gen_random_uuid(),club,'2026-03-01',99,'env-admin' FROM fixture;
INSERT INTO club_subscription_payment_months(id,club_id,payment_id,month,amount)
 SELECT gen_random_uuid(),club_id,id,'2026-03',50 FROM club_subscription_payments;
INSERT INTO club_training_plan_changes(id,club_id,actor_id,action,details)
 SELECT gen_random_uuid(),club,replace(coach::text,'-',''),'grant','{"kind":"free","enabled":true}' FROM fixture;
INSERT INTO partner_discounts(name,code,theme_color,updated_at)
 VALUES ('Demo','Demo','',now()), ('Demo2','Demo2','#abcdef',now());
INSERT INTO team_discount_configs(club_id,discount_id,team_group,"order")
 SELECT club,id,0,CASE WHEN code='Demo' THEN 888123456 ELSE -1 END FROM fixture,partner_discounts;
INSERT INTO partner_discount_usage(id,partner,action,date,player_id)
 SELECT gen_random_uuid(),'Demo','view',current_date,player FROM roster LIMIT 1;
INSERT INTO page_clicks(action) VALUES ('chatbot_cta_form'),('unrestricted');
UPDATE training_sessions SET occurrence_key=upper(occurrence_key),
 scope_key=replace(scope_key,id::text,upper(id::text));
UPDATE training_plan_documents SET content=jsonb_set(content,'{sections,1}', '{"drawing":{"layout":{"background":{"src":"data:image/jpeg;base64,abc"}}}}',true);
UPDATE cron_job_runs SET id=id+10000;
INSERT INTO club_matches(club_id,category,event_type,match_date,match_time,opponent,location,updated_at)
 SELECT club,'friendly','match','2026-03-02','12:00','Демо','Демо',now() FROM fixture;
UPDATE club_matches SET team_groups=ARRAY[0,2015],duration_minutes=1440,home_score=0,away_score=999,
  max_spots=200,event_type='competition';
UPDATE club_matches SET team_groups=NULL WHERE club_id=(SELECT club FROM fixture WHERE n=3);
UPDATE club_matches SET team_groups=ARRAY[0,-1,9999,10000] WHERE club_id=(SELECT club FROM fixture WHERE n=2);
INSERT INTO team_discount_configs(club_id,discount_id,team_group,"order")
 SELECT club,id,g,1 FROM fixture,partner_discounts,unnest(ARRAY[-1,9999,10000]) g WHERE code='Demo';
UPDATE players SET team_group=CASE i WHEN 14 THEN 0 WHEN 15 THEN -1 ELSE 10000 END
 FROM roster WHERE id=player AND i BETWEEN 14 AND 16;
UPDATE training_session_players SET team_group=p.team_group FROM players p WHERE p.id=player_id;
UPDATE club_training_schedule_groups SET team_groups=ARRAY[10000,-1,0];
UPDATE training_sessions SET team_group=10000,scope_key='team_group:10000',team_groups=ARRAY[-1,10000]
 WHERE scope_type='teamGroup' AND club_id=(SELECT club FROM fixture WHERE n=2);
UPDATE attendance_memberships SET scope_key='team_group:10000' WHERE player_id IN (SELECT player FROM roster WHERE i=16);
UPDATE training_notes SET scope_key='team_group:-1' WHERE training_date='2026-03-06';
UPDATE player_report_archives SET report=jsonb_set(report,'{teamGroup}','10000');
INSERT INTO calculator_price_revisions(id,revision,billing_mode,effective_month,monthly,actor_id)
 SELECT gen_random_uuid(),r,'monthly',m,50,'env-admin' FROM (VALUES (1000001,'2026-03'),(1000000,'2026-02')) v(r,m);
INSERT INTO training_plan_price_revisions(id,revision,billing_mode,effective_month,monthly,actor_id)
 SELECT gen_random_uuid(),r,'monthly',m,50,'env-admin' FROM (VALUES (1000001,'2026-03'),(1000000,'2026-02')) v(r,m);
INSERT INTO club_match_registrations(id,match_id,player_id)
 SELECT 987654321+i,m.id,player FROM roster r JOIN club_matches m ON m.club_id=r.club
 WHERE n=1 AND i<=3;
SELECT setval(pg_get_serial_sequence('cron_job_runs','id'),987654321);
CREATE SCHEMA other;
CREATE TABLE other.contact(secret text);
INSERT INTO other.contact VALUES ('synthetic contact');
COMMENT ON COLUMN players.full_name IS 'synthetic comment';
ALTER TYPE player_status ADD VALUE 'extra_label';
INSERT INTO sent_message_recipients(message_id,player_name)
 SELECT m.id,a.report->>'fullName' FROM sent_messages m
 JOIN player_report_archives a ON a.club_id=m.club_ids[1] WHERE m.audience='players';
INSERT INTO players(id,club_id,full_name,updated_at)
 SELECT gen_random_uuid(),club,'А Б',now() FROM fixture CROSS JOIN generate_series(1,2305) WHERE n=1;
SELECT lo_from_bytea(0,decode('010203','hex'));
COMMIT;
