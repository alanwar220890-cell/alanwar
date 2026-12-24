import json,subprocess,os,wave,sys
sys.path.insert(0,'/home/claude/hv2');from scen import S as S0
S={k:(t,[(c,y) for c,y,a in st]) for k,(t,st) in S0.items()}
for k,(t,steps) in S.items():
    if len(sys.argv)>1 and k not in sys.argv[1:]:continue
    a=f'/home/claude/hv2/aud/{k}.wav'
    if not os.path.exists(a):print('skip',k);continue
    w=wave.open(a);D=w.getnframes()/w.getframerate();w.close()
    wt=[len(s[1])+12 for s in steps];tw=sum(wt);lead=0.3;tail=1.2
    out=subprocess.run(['ffmpeg','-i',a,'-af','silencedetect=noise=-35dB:d=0.35','-f','null','-'],capture_output=True,text=True).stderr
    import re;SE=[float(x) for x in re.findall(r'silence_end: ([0-9.]+)',out)]
    bnd=[];c=0
    for x in wt[:-1]:
        c+=D*x/tw;near=[e for e in SE if abs(e-c)<=1.6];c2=min(near,key=lambda e:abs(e-c))-0.15 if near else c;bnd.append(c2)
    pts=[0]+bnd+[D];durs=[max(0.8,pts[i+1]-pts[i]) for i in range(len(wt))];durs[0]+=lead;durs[-1]+=tail
    L=''.join(f"file '/home/claude/hv2/slides/{k}_{i}.jpg'\nduration {d:.3f}\n" for i,d in enumerate(durs))+f"file '/home/claude/hv2/slides/{k}_{len(steps)-1}.jpg'\n"
    open('/home/claude/hv2/list.txt','w').write(L)
    o=f'/home/claude/hv2/out/{k}.mp4'
    subprocess.run(['ffmpeg','-y','-loglevel','error','-f','concat','-safe','0','-i','/home/claude/hv2/list.txt','-i',a,'-filter_complex',f'[0:v]fps=30,format=yuv420p[v];[1:a]adelay={int(lead*1000)}|{int(lead*1000)},aresample=44100,apad,atrim=duration={D+lead+tail:.2f}[a]','-map','[v]','-map','[a]','-c:v','libx264','-crf','28','-preset','veryfast','-tune','stillimage','-c:a','aac','-b:a','64k','-ac','1','-movflags','+faststart','-t',f'{D+lead+tail:.2f}',o+'.tmp.mp4'],check=True)
    os.rename(o+'.tmp.mp4',o)
    subprocess.run(['cp',f'/home/claude/hv2/slides/{k}_0.jpg',f'/home/claude/hv2/out/{k}.jpg'])
    print(k,round(D+lead+tail,1),'s',round(os.path.getsize(o)/1e6,2),'MB')
