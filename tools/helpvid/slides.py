import json,base64,sys
from playwright.sync_api import sync_playwright
import sys;sys.path.insert(0,'/home/claude/hv2');from scen import S as S0
S={k:(t,[(c,y) for c,y,a in st]) for k,(t,st) in S0.items()}
T="""<html dir="rtl"><head><meta charset="utf-8"><style>
body{margin:0;width:720px;height:1280px;background:linear-gradient(180deg,#f6f6f7,#ececef);font-family:Cairo,'Noto Naskh Arabic',Tahoma,sans-serif;overflow:hidden;position:relative}
.top{height:118px;background:#c0161f;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 34px}
.top b{font-size:38px}.top span{font-size:22px;opacity:.9;background:rgba(255,255,255,.18);padding:6px 14px;border-radius:20px}
.ph{position:absolute;top:140px;left:50%;transform:translateX(-50%);width:420px;height:762px;border-radius:38px;background:#111;padding:12px;box-shadow:0 18px 40px rgba(0,0,0,.25)}
.ph img{width:420px;height:762px;object-fit:cover;object-position:top;border-radius:28px;display:block}
.cap{position:absolute;bottom:34px;left:34px;right:34px;background:#fff;border-radius:24px;padding:22px 26px;box-shadow:0 8px 24px rgba(0,0,0,.12);border-right:10px solid #c0161f}
.cap h2{margin:0 0 6px;font-size:34px;color:#c0161f}.cap p{margin:0;font-size:24px;line-height:1.55;color:#222}
.dots{position:absolute;top:938px;width:100%;text-align:center}.dots i{display:inline-block;width:14px;height:14px;border-radius:50%;background:#ccc;margin:0 5px}.dots i.on{background:#c0161f;width:34px;border-radius:8px}
.brand{position:absolute;bottom:6px;width:100%;text-align:center;font-size:15px;color:#999}
</style></head><body><div class="top"><b>📘 %TITLE%</b><span dir="ltr">%N%</span></div><div class="ph"><img src="data:image/jpeg;base64,%IMG%"></div><div class="dots">%DOTS%</div><div class="cap"><h2>%CAP%</h2><p>%SAY%</p></div><div class="brand">ALANWAR AI · دليل الاستخدام</div></body></html>"""
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome');pg=b.new_page(viewport={'width':720,'height':1280})
    pg.route('**/*',lambda r:r.abort() if r.request.url.startswith('http') else r.continue_())
    for k,(title,steps) in S.items():
        if len(sys.argv)>1 and k not in sys.argv[1:]:continue
        for i,(cap,say) in enumerate(steps):
            img=base64.b64encode(open(f'/home/claude/hv2/shots/{k}_{i}.jpg','rb').read()).decode()
            h=T.replace('%TITLE%',title).replace('%N%',f'{i+1} / {len(steps)}').replace('%IMG%',img).replace('%CAP%',cap).replace('%SAY%',say).replace('%DOTS%',''.join('<i class="on"></i>' if j==i else '<i></i>' for j in range(len(steps))))
            pg.set_content(h);pg.wait_for_timeout(120);pg.screenshot(path=f'/home/claude/hv2/slides/{k}_{i}.jpg',type='jpeg',quality=92)
