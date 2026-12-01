"""Check the real service's model readiness without printing credentials."""
from pathlib import Path
import json,re,urllib.request,urllib.error

ROOT=Path(__file__).resolve().parents[1]
BASE='http://127.0.0.1:8770'
OPENER=urllib.request.build_opener(urllib.request.ProxyHandler({}))

def main():
    page=OPENER.open(BASE+'/desktop',timeout=5).read().decode()
    token=re.search(r'name="paper-desktop-session" content="([^"]+)"',page).group(1)
    def request(path,post=False):
        headers={'Authorization':'Bearer '+token,'Origin':BASE,'Content-Type':'application/json'}
        req=urllib.request.Request(BASE+path,data=b'{}' if post else None,headers=headers)
        try:
            with OPENER.open(req,timeout=32) as r:return r.status,json.load(r)
        except urllib.error.HTTPError as e:return e.code,json.load(e)
    _,state=request('/api/state');_,config=request('/api/model-config')
    code,result=request('/api/model-check',True)
    report={'date':'2026-11-13','service_running':True,'key_configured':state['ai_enabled'],'model_config':config,
        'real_connection_test_http':code,'model_status':result.get('model_status'),
        'error':result.get('error',''),'image_analysis_verified':False,
        'cloud_request_sent':bool(state['ai_enabled']),'ready_for_three_client_model_run':False}
    if not state['ai_enabled']:report['required_action']='在本机 Web 的设备与模型页面输入该服务对应的有效 API Key；本次密钥只保留在服务内存中。'
    elif code!=200:report['required_action']='按返回错误核对 Base URL、凭证、模型权限和额度。'
    else:report['required_action']='文字连接已通过；还需以支持图片输入的模型验证纸面识别和画面分析，不能只凭文字连接宣称全部可用。'
    target=ROOT/'verification'/'model-readiness-2026-11-13.json'
    target.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
