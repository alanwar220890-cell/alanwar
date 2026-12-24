import json,sys,re,base64,wave
for f in sys.argv[1:]:
    r=json.load(open(f))['result'];m=re.search(r'(\[.*\])\s*</untrusted',r,re.S);rows=json.loads(m.group(1))
    for x in rows:
        pcm=base64.b64decode(x['b64']);w=wave.open(f"/home/claude/hv2/aud/{x['key']}.wav",'wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(x['rate'] or 24000);w.writeframes(pcm);w.close();print(x['key'],round(len(pcm)/2/(x['rate'] or 24000),1))
