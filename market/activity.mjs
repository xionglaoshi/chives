export async function ownerLibrary(pool,actor){
   const result=await pool.query(`select case when b.ledger_device is not null then jsonb_build_object(
      'day',d.day::text,'sealed',os.day is not null,'received',s.day is not null,
      'verified',coalesce(s.verified,false),'prelaunch',coalesce(s.evidence->>'prelaunch','false')='true',
      'fills',(select count(*) from jsonb_array_elements(s.evidence->'trades') t where (t->>'shares')::int>0),
      'positions',jsonb_array_length(s.evidence->'positions')) end as activity,b.id,b.slug,b.auto_publish,b.share_usage,b.ledger_device is not null as ledger_public,coalesce(b.ledger_device=$2,false) as ledger_here,v.digest,v.created_at,r.id release_id,r.version,v.payload->>'release' private_version,
    v.payload->>'name' name,u.official,rr.auto_publish requested_auto,
    exists(select 1 from releases x where x.bot_id=b.id and x.digest=v.digest) already_issued
    from bots b join users u on b.owner_id=u.id left join lateral(select digest,created_at,payload from versions where bot_id=b.id order by created_at desc limit 1) v on true
    left join lateral(select id,version from releases where bot_id=b.id and withdrawn_at is null order by published_at desc limit 1) r on true
    left join release_reviews rr on rr.bot_id=b.id and rr.digest=v.digest and rr.approved_at is null
    cross join (select max(day) as day from benchmark_archive) d
    left join accounts a on a.bot_id=b.id
    left join settlements s on s.account_id=a.id and s.day=d.day
    left join opening_seals os on os.account_id=a.id and os.day=d.day and os.device_id=b.ledger_device
    where b.owner_id=$1 order by b.slug`,[actor.id,actor.device])
   return result.rows
}

export async function privatePackage(pool,actor,{botId,slug,digest}){
 const {rows:[row]}=await pool.query(`select v.payload from bots b join users u on u.id=b.owner_id
  cross join lateral(select digest,payload from versions where bot_id=b.id order by created_at desc limit 1) v
  where b.owner_id=$1 and not u.disabled and not u.official and b.id=$2 and b.slug=$3 and v.digest=$4`,
  [actor.id,botId,slug,digest])
 if(!row)throw Error('私仓版本不可用')
 return row.payload
}
