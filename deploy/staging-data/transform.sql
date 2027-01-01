-- All functions and lookup tables live only in this psql session.
CREATE FUNCTION pg_temp.bounded(v int, lo int, hi int) RETURNS int LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT greatest(lo,least(hi,v))
$$;
CREATE FUNCTION pg_temp.team(club_id uuid, value int) RETURNS int LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE result int;
BEGIN
 IF value BETWEEN 0 AND 9999 OR current_setting('myteam.verify')='on' THEN RETURN value; END IF;
 SELECT replacement INTO STRICT result FROM pg_temp.team_map WHERE club=club_id AND original=value;
 RETURN result;
END $$;
CREATE FUNCTION pg_temp.token(s text) RETURNS bytea LANGUAGE sql STABLE STRICT AS $$
 SELECT sha256(convert_to(current_setting('myteam.key') || ':' || s, 'UTF8'))
$$;
CREATE FUNCTION pg_temp.code(s text) RETURNS text LANGUAGE sql STABLE STRICT AS $$
 SELECT left(encode(pg_temp.token(s),'hex'),12)
$$;
CREATE FUNCTION pg_temp.number(s text) RETURNS text LANGUAGE sql STABLE STRICT AS $$
 SELECT lpad((('x'||pg_temp.code(s))::bit(48)::bigint)::text,15,'0')
$$;
CREATE FUNCTION pg_temp.id(v uuid) RETURNS uuid LANGUAGE sql STABLE STRICT AS $$
 SELECT CASE WHEN current_setting('myteam.verify')='on' THEN v ELSE
   overlay(overlay(left(encode(pg_temp.token(v::text),'hex'),32)
   placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid END
$$;
CREATE FUNCTION pg_temp.ids(v uuid[]) RETURNS uuid[] LANGUAGE sql STABLE STRICT AS $$
 SELECT ARRAY(SELECT pg_temp.id(x) FROM unnest(v) x)
$$;
CREATE FUNCTION pg_temp.actor_id(s text) RETURNS text LANGUAGE sql STABLE STRICT AS $$
 SELECT pg_temp.id(CASE WHEN s ~* '^([a-f0-9]{32}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$'
              THEN s::uuid ELSE md5(s)::uuid END)::text
$$;
CREATE FUNCTION pg_temp.actor(s text) RETURNS text LANGUAGE sql STABLE STRICT AS $$
 SELECT CASE WHEN s IN ('env-admin','migration') THEN s
   WHEN s ~ '^coach-group:([a-fA-F0-9]{32}|[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$'
     THEN 'coach-group:'||pg_temp.actor_id(substr(s,13))
   ELSE pg_temp.actor_id(s) END
$$;
CREATE FUNCTION pg_temp.remap(s text) RETURNS text LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE v text;
BEGIN
 FOR v IN SELECT (regexp_matches(s,'[a-fA-F0-9-]{36}','g'))[1] LOOP
   s := replace(s,v,pg_temp.id(v::uuid)::text);
 END LOOP;
 RETURN s;
END $$;
CREATE FUNCTION pg_temp.draw(old float8, low int, high int) RETURNS int LANGUAGE sql VOLATILE AS $$
 SELECT CASE WHEN old IS NULL THEN NULL ELSE n + (skip AND n >= old)::int END
 FROM (SELECT low + (bits % (high-low+1-skip::int))::int n, skip
       FROM (SELECT ('x'||encode(public.gen_random_bytes(4),'hex'))::bit(32)::bigint bits,
                    old BETWEEN low AND high AND old=trunc(old) AS skip) draw) r
$$;
CREATE FUNCTION pg_temp.birthday(d date) RETURNS date LANGUAGE sql VOLATILE STRICT AS $$
 SELECT date_trunc('year',d)::date + pg_temp.draw(d-date_trunc('year',d)::date,0,days-1)
 FROM (SELECT (date_trunc('year',d)+interval '1 year')::date-date_trunc('year',d)::date days) y
$$;
-- Reserve source names before assigning a unique name to each original identity.
CREATE FUNCTION pg_temp.candidate(s text, person_id uuid, attempt int) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
 n text := pg_temp.number(person_id::text||':'||attempt);
 short_names text[] := ARRAY['Ива','Лия','Иво','Ана','Яна','Ема','Мия','Ева','Дея','Ясен','Жана','Лора','Вера','Мила','Рая','Крис'];
 first_names text[] := ARRAY['Петър','Мария','Иван','Стефан','Никола','Даниела','Борислав','Екатерина','Радостин','Теодора','Димитър','Александра','Кристина','Васил','Михаил','Антония','Виктор','Симона','Росица','Калоян','Георги','Антон','Валентин','Елена'];
 stems text[] := ARRAY['Фикт','Проб','Дем','Мним','Макет','Измисл','Тест','Сценар','Приказ','Игров','Сънов','Образ'];
 endings text[] := ARRAY['анов','ев','инов','унов','илов','янов','иновски','овски','арев','енов','исов','иров'];
 middle_names text[] := ARRAY['Фиктин','Пробинов','Деминов','Мниминов','Макетинов','Сценариев','Тестинов','Измислиев'];
 first_name text;
 last_name text;
BEGIN
 IF current_setting('myteam.verify')='on' THEN
   IF (split_part(s,' ',1)=ANY(short_names) OR split_part(s,' ',1)=ANY(first_names)
       OR split_part(s,' ',1) ~ '^Проб[бвгджзклмнпрстфх]{8}$')
      AND EXISTS (SELECT FROM unnest(stems) a, unnest(endings) b
                  WHERE split_part(s,' ',-1) ~ ('^'||a||'[бвгджзклмнпрстфх]{0,8}'||b||'$'))
      AND (array_length(string_to_array(s,' '),1)=2 OR
           (array_length(string_to_array(s,' '),1)=3 AND split_part(s,' ',2)=ANY(middle_names))) THEN
     RETURN s;
   END IF;
   RETURN NULL;
 END IF;
 IF length(s)<12 THEN first_name := short_names[1+substr(n,1,3)::int%cardinality(short_names)];
 ELSE first_name := first_names[1+substr(n,1,3)::int%cardinality(first_names)]; END IF;
 -- Even a roster reserving every ordinary first name must have a way out.
 IF attempt>=16 THEN
   first_name := 'Проб'||translate(left(pg_temp.code(person_id::text||':first:'||attempt),8),
                                  '0123456789abcdef','бвгджзклмнпрстфх');
 END IF;
 last_name := stems[1+substr(n,4,3)::int%cardinality(stems)]||endings[1+substr(n,7,3)::int%cardinality(endings)];
 IF attempt>0 THEN
   last_name := stems[1+substr(n,4,3)::int%cardinality(stems)] ||
        translate(left(pg_temp.code(person_id::text||':'||attempt),8),'0123456789abcdef','бвгджзклмнпрстфх') ||
        endings[1+substr(n,7,3)::int%cardinality(endings)];
 ELSIF length(s)>18 THEN
   RETURN first_name||' '||middle_names[1+substr(n,10,3)::int%cardinality(middle_names)]||' '||last_name;
 END IF;
 RETURN first_name||' '||last_name;
END $$;
CREATE FUNCTION pg_temp.person(s text, person_id uuid) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE
 result text;
BEGIN
 IF s IS NULL THEN RETURN NULL; END IF;
 IF current_setting('myteam.verify')='on' THEN RETURN pg_temp.candidate(s,NULL,0); END IF;
 person_id := coalesce((SELECT original FROM pg_temp.aliases WHERE snapshot=person_id),person_id);
 SELECT name INTO result FROM pg_temp.names WHERE original=person_id;
 IF FOUND THEN RETURN result; END IF;
 FOR attempt IN 0..999 LOOP
   result := pg_temp.candidate(s,person_id,attempt);
   IF NOT EXISTS (SELECT FROM pg_temp.reserved WHERE value=ANY(
            string_to_array(lower(result COLLATE "C.utf8"),' '))) THEN
     INSERT INTO pg_temp.names VALUES(person_id,result) ON CONFLICT DO NOTHING;
     IF FOUND THEN RETURN result; END IF;
   END IF;
 END LOOP;
 RAISE EXCEPTION 'No available name';
END $$;
-- Put a unique JPEG comment immediately after SOI. Each club can have many image rows.
CREATE FUNCTION pg_temp.picture(v uuid, data bytea) RETURNS bytea LANGUAGE sql STABLE STRICT AS $$
 SELECT substring(data from 1 for 2)||decode('fffe0022','hex')||pg_temp.token(v::text)||substring(data from 3)
$$;

CREATE FUNCTION pg_temp.checked(s text, pattern text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
 IF s !~ ('^('||pattern||')$') THEN RAISE EXCEPTION 'Invalid structured field'; END IF;
 RETURN s;
END $$;
CREATE FUNCTION pg_temp.demo_text(s text, identity text) RETURNS text LANGUAGE plpgsql STABLE STRICT AS $$
BEGIN
 IF current_setting('myteam.verify')='on' THEN RETURN pg_temp.checked(s,'Демо [a-f0-9]{12}'); END IF;
 RETURN 'Демо '||pg_temp.code(identity);
END $$;
CREATE FUNCTION pg_temp.dates(v jsonb, pattern text) RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT coalesce(jsonb_agg(pg_temp.checked(d,pattern)),'[]')
 FROM jsonb_array_elements_text(v) d
$$;
CREATE FUNCTION pg_temp.field_selection(v jsonb) RETURNS jsonb LANGUAGE sql STABLE STRICT AS $$
 SELECT jsonb_build_object('trainingFieldId',pg_temp.id((v->>'trainingFieldId')::uuid),
   'trainingFieldPieceIds',ARRAY(SELECT pg_temp.id(x::uuid)
     FROM jsonb_array_elements_text(coalesce(v->'trainingFieldPieceIds','[]')) x))
$$;
CREATE FUNCTION pg_temp.activity(v jsonb) RETURNS jsonb LANGUAGE sql STABLE STRICT AS $$
 SELECT CASE WHEN v='null' THEN NULL ELSE coalesce(jsonb_agg(jsonb_build_object('from',pg_temp.checked(x->>'from', 'MONTH_PATTERN'),
   'until',pg_temp.checked(x->>'until','MONTH_PATTERN')) ||
   CASE WHEN x->'billingStart'='true' THEN '{"billingStart":true}'::jsonb ELSE '{}'::jsonb END),'[]') END
 FROM jsonb_array_elements(nullif(v,'null')) x
$$;
CREATE FUNCTION pg_temp.report(v jsonb, rowdata jsonb) RETURNS jsonb LANGUAGE sql VOLATILE STRICT AS $$
 SELECT jsonb_build_object('id', pg_temp.id((rowdata->>'id')::uuid),
   'fullName',pg_temp.person(v->>'fullName',(rowdata->>'id')::uuid),
   'teamGroup',pg_temp.team((rowdata->>'club_id')::uuid,(v->>'teamGroup')::int),
   'isActive',false,'isDeleted',true,'reportActivity',pg_temp.activity(v->'reportActivity'),
   'paymentAmount',NULL,'firstBillingMonth',(v->>'firstBillingMonth')::timestamptz,
   'paymentWorkflow',(v->>'paymentWorkflow')::public.payment_workflow,
   'paymentLogs',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'id',pg_temp.id((x->>'id')::uuid),'paidFor',(x->>'paidFor')::timestamptz,
     'paidAt',(x->>'paidAt')::timestamptz,'amount',((x->>'amount')::numeric(10,2))::text,
     'currency',pg_temp.checked(x->>'currency','EUR|BGN')))
     FROM jsonb_array_elements(v->'paymentLogs') x),'[]'),
   'paymentWaivers',coalesce((SELECT jsonb_agg(jsonb_build_object('waivedFor',(x->>'waivedFor')::timestamptz))
     FROM jsonb_array_elements(v->'paymentWaivers') x),'[]'))
$$;
CREATE FUNCTION pg_temp.layout(club uuid, image uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT '{"version":2,"sport":"football","surface":"full","objects":[]}'::jsonb ||
 CASE WHEN image IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('background',jsonb_build_object(
  'src','/api/admin/clubs/'||pg_temp.id(club)||'/training-plans/images/'||pg_temp.id(image),
  'x',50,'y',50,'width',80,'height',80,'rotation',0)) END
$$;
CREATE FUNCTION pg_temp.document(v jsonb, rowdata jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
 result jsonb := 'BLANK_DOCUMENT';
 section jsonb;
 image uuid;
 idx integer := 0;
BEGIN
 result := jsonb_set(result,'{session,title}',to_jsonb(CASE WHEN current_setting('myteam.verify')='on'
   THEN rowdata->>'title' ELSE 'Документ '||pg_temp.code(rowdata->>'id') END));
 FOR section IN SELECT * FROM jsonb_array_elements(v->'sections') LOOP
   IF section#>>'{drawing,layout,background,src}' ~ '^/api/admin/clubs/UUID_PATTERN/training-plans/images/UUID_PATTERN$' THEN
     image := split_part(section#>>'{drawing,layout,background,src}','/',8)::uuid;
     result := jsonb_set(result,ARRAY['sections',idx::text,'drawing'],jsonb_build_object(
      'sourceId', pg_temp.id((section#>>'{drawing,sourceId}')::uuid),
      'title',pg_temp.demo_text(coalesce(section#>>'{drawing,title}',''),rowdata->>'id'),
      'layout', pg_temp.layout((rowdata->>'club_id')::uuid,image)));
   END IF;
   idx := idx+1;
 END LOOP;
 RETURN result;
END $$;
CREATE FUNCTION pg_temp.rebuild(kind text, v jsonb, rowdata jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT AS $$
BEGIN
 CASE kind
 WHEN 'times' THEN RETURN (SELECT coalesce(jsonb_object_agg(pg_temp.checked(d,'DATE_PATTERN'),
   pg_temp.checked(t,'TIME_PATTERN')),'{}') FROM jsonb_each_text(v) e(d,t)
   WHERE d ~ '^DATE_PATTERN$' AND btrim(t)<>'');
 WHEN 'fields' THEN RETURN (SELECT coalesce(jsonb_object_agg(pg_temp.checked(d,'DATE_PATTERN'),
   pg_temp.field_selection(f)),'{}') FROM jsonb_each(v) e(d,f)
   WHERE d ~ '^DATE_PATTERN$');
 WHEN 'recurrences' THEN RETURN (SELECT coalesce(jsonb_agg(pg_temp.field_selection(x) ||
   jsonb_build_object('id',pg_temp.id((x->>'id')::uuid),'trainingTime',pg_temp.checked(x->>'trainingTime','TIME_PATTERN'),
   'trainingDurationMinutes',pg_temp.bounded((x->>'trainingDurationMinutes')::int,1,1440),
   'weekday',pg_temp.bounded((x->>'weekday')::int,1,7),
   'excludedDates',pg_temp.dates(coalesce(x->'excludedDates','[]'),'DATE_PATTERN'))),'[]')
   FROM jsonb_array_elements(v) x);
 WHEN 'activity' THEN RETURN pg_temp.activity(v);
 WHEN 'report' THEN RETURN pg_temp.report(v,rowdata);
 WHEN 'paid' THEN RETURN (SELECT coalesce(jsonb_agg(to_char(x::timestamptz,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),'[]')
   FROM jsonb_array_elements_text(v) x WHERE x ~ '^DATE_PATTERNT[0-9:.]+Z$');
 WHEN 'request' THEN RETURN jsonb_build_object('months',pg_temp.dates(v->'months','MONTH_PATTERN'),
   'paidOn',rowdata->>'paid_on','note',CASE WHEN current_setting('myteam.verify')='on' THEN rowdata->>'note' WHEN rowdata->>'note' IS NOT NULL THEN 'Демо '||pg_temp.code(rowdata->>'id') END,
   'expectedTotal',((rowdata->>'total')::numeric(14,2))::text);
 WHEN 'details' THEN RETURN jsonb_strip_nulls(jsonb_build_object(
   'paymentId',pg_temp.id((v->>'paymentId')::uuid),'months',pg_temp.dates(v->'months','MONTH_PATTERN'),
   'paidOn',pg_temp.checked(v->>'paidOn','DATE_PATTERN'),'total',((v->>'total')::numeric(14,2))::text,
   'amount',((v->>'amount')::numeric(14,2))::text,'effectiveMonth',pg_temp.checked(v->>'effectiveMonth','MONTH_PATTERN'),
   'oldAmount',((v->>'oldAmount')::numeric(14,2))::text,'newAmount',((v->>'newAmount')::numeric(14,2))::text,
   'expectedTotal',((v->>'expectedTotal')::numeric(14,2))::text,
   'note',pg_temp.demo_text(v->>'note',rowdata->>'id'),
   'billingMode',pg_temp.checked(v->>'billingMode','monthly|yearly|lifetime'),
   'kind',pg_temp.checked(v->>'kind','trial|contract|free'),
   'enabled',(v->>'enabled')::boolean,'cancelledAt',(v->>'cancelledAt')::timestamptz,
   'before',pg_temp.checked(v->>'before','monthly|yearly|lifetime|DATE_PATTERN'),
   'after',pg_temp.checked(v->>'after','DATE_PATTERN'),
   'previousMode',pg_temp.checked(v->>'previousMode','paid|trial|contract'),
   'previousTrialEndDate',pg_temp.checked(v->>'previousTrialEndDate','DATE_PATTERN'),
   'previousFirstBillingMonth',pg_temp.checked(v->>'previousFirstBillingMonth','MONTH_PATTERN'),
   'mode',pg_temp.checked(v->>'mode','paid|trial|contract'),
   'firstBillingMonth',pg_temp.checked(v->>'firstBillingMonth','MONTH_PATTERN'),
   'trialEndDate',pg_temp.checked(v->>'trialEndDate','DATE_PATTERN')));
 WHEN 'cycle' THEN RETURN jsonb_build_object('version',2,'format','','age','','season','','half','','number','','saturday','','sunday','','rows',
   (SELECT coalesce(jsonb_agg(jsonb_build_object('id',pg_temp.id((x->>'id')::uuid),
     'cells',ARRAY['','','','',''])),'[]') FROM jsonb_array_elements(v->'rows') x));
 WHEN 'layout' THEN RETURN pg_temp.layout((rowdata->>'club_id')::uuid,(rowdata->>'background_image_id')::uuid);
 WHEN 'document' THEN RETURN pg_temp.document(v,rowdata);
 ELSE RAISE EXCEPTION 'Unknown JSON handler';
 END CASE;
END $$;

-- Isolate a malformed JSON row without returning the database error or its contents.
CREATE FUNCTION pg_temp.try_json(kind text, v jsonb, rowdata jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE STRICT AS $$
BEGIN
 RETURN pg_temp.rebuild(kind,v,rowdata);
EXCEPTION WHEN OTHERS THEN
 RETURN NULL;
END $$;
