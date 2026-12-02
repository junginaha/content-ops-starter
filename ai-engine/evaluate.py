import argparse,json,urllib.request
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--endpoint",required=True)
    p.add_argument("--model",required=True)
    p.add_argument("--test",required=True)
    a=p.parse_args()
    import os
    rows=[json.loads(l) for l in open(a.test,encoding="utf-8") if l.strip()]
    if not rows: raise ValueError("Empty evaluation set")
    exact=0
    for r in rows:
        req=urllib.request.Request(a.endpoint.rstrip("/")+"/chat/completions",data=json.dumps({"model":a.model,"messages":[{"role":"user","content":r["instruction"]+"\n"+r["input"]}],"temperature":0}).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+os.getenv("MODEL_API_KEY","")})
        with urllib.request.urlopen(req,timeout=120) as response:
            answer=json.load(response)["choices"][0]["message"]["content"]
        exact+=answer.strip()==r["output"].strip()
    print(json.dumps({"count":len(rows),"exact_match":exact/len(rows),"note":"Exact match only; expert review required"}))
if __name__=="__main__":main()
