import sys,json
sys.path.insert(0,'/home/claude/hv2');from scen import S
from playwright.sync_api import sync_playwright
HL="""(sel)=>{document.querySelectorAll('.__hl').forEach(x=>x.remove());if(!sel)return 'none';
for(const s of sel.split(',')){let els;if(s.trim().startsWith('T~')){const q=s.trim().slice(2);els=[...document.querySelectorAll('h2,h3,button,label,summary,th')].filter(x=>x.innerText.includes(q))}else{try{els=[...document.querySelectorAll(s.trim())]}catch(e){continue}}
 els.slice(0,1).forEach(x=>{let p=x.closest('details');while(p){p.open=true;p=p.parentElement&&p.parentElement.closest('details')}});
 const md=document.querySelector('.md');const e=els.find(x=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0&&(!md||md.contains(x)||!s.includes('.md'))});
 if(!e)continue;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();const o=document.createElement('div');o.className='__hl';
 Object.assign(o.style,{position:'fixed',left:(r.left-6)+'px',top:(r.top-6)+'px',width:(r.width+12)+'px',height:(r.height+12)+'px',border:'4px solid #e11',borderRadius:'12px',boxShadow:'0 0 0 9999px rgba(0,0,0,.38), 0 0 18px #f44',zIndex:99999,pointerEvents:'none'});document.body.appendChild(o);return 'ok:'+s.trim()}
return 'MISS'}"""
only=sys.argv[1:]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    ctx=b.new_context(viewport={'width':390,'height':708},device_scale_factor=2);pg=ctx.new_page();E=[];pg.on('pageerror',lambda e:E.append(str(e)[:100]))
    pg.add_init_script("try{Object.defineProperty(window,'Notification',{value:{permission:'granted',requestPermission:()=>Promise.resolve('granted')}})}catch(e){}")
    pg.route('**/supabase.min.js',lambda r:r.fulfill(path='/home/claude/hv/h/fake3.js',content_type='application/javascript'))
    pg.route('**/config.js',lambda r:r.fulfill(body='window.CFG={url:"https://x.supabase.co",key:"y"}',content_type='application/javascript'))
    pg.route('**/fonts.g*/**',lambda r:r.abort())
    pg.goto('file:///home/claude/alanwar/index.html');pg.wait_for_timeout(3500)
    rep={}
    for k,(title,steps) in S.items():
        if only and k not in only:continue
        for i,(cap,say,a) in enumerate(steps):
            pg.evaluate("document.querySelectorAll('.md,#pushgate,#pushbar,.__hl').forEach(x=>x.remove());window.scrollTo(0,0)")
            if a.get('js','').startswith('window.__NOSHIFT'):pg.evaluate(a['js'])
            pg.evaluate(f"go('{a['go']}')");pg.wait_for_timeout(1300)
            for c in [a.get('click'),a.get('then')]:
                if c:
                    try:pg.click(c,timeout=2000);pg.wait_for_timeout(1000)
                    except Exception as e:rep[f'{k}_{i}']='CLICKFAIL '+c
            if a.get('js') and not a['js'].startswith('window.__NOSHIFT'):
                try:pg.evaluate(a['js']);pg.wait_for_timeout(1200)
                except Exception as e:rep[f'{k}_{i}']='JSFAIL '+str(e)[:80]
            pg.evaluate("document.querySelectorAll('#pushgate,#pushbar').forEach(x=>x.remove())")
            if a.get('top'):pg.evaluate("window.scrollTo(0,0)")
            r=pg.evaluate(HL,a.get('hl',''));pg.wait_for_timeout(250)
            if r=='MISS':rep[f'{k}_{i}']='HLMISS '+a['hl']
            pg.screenshot(path=f'shots/{k}_{i}.jpg',type='jpeg',quality=90)
    print(json.dumps(rep,ensure_ascii=False,indent=0));print(E[:5])
