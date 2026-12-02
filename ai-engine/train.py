import argparse, json
from pathlib import Path
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--model",required=True)
    p.add_argument("--data",required=True)
    p.add_argument("--output",required=True)
    p.add_argument("--steps",type=int,default=100)
    a=p.parse_args()
    import torch
    from datasets import load_dataset
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig, TrainingArguments, Trainer, DataCollatorForSeq2Seq
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    if not torch.cuda.is_available(): raise RuntimeError("CUDA GPU required")
    tok=AutoTokenizer.from_pretrained(a.model)
    if tok.pad_token is None: tok.pad_token=tok.eos_token
    model=AutoModelForCausalLM.from_pretrained(a.model,quantization_config=BitsAndBytesConfig(load_in_4bit=True,bnb_4bit_quant_type="nf4",bnb_4bit_compute_dtype=torch.bfloat16),device_map={"":0})
    model=get_peft_model(prepare_model_for_kbit_training(model),LoraConfig(r=16,lora_alpha=32,target_modules="all-linear",task_type="CAUSAL_LM"))
    def encode(r):
        messages=[{"role":"user","content":r["instruction"]+"\n"+r["input"]}]
        prefix=tok.apply_chat_template(messages,tokenize=True,add_generation_prompt=True)
        full=tok.apply_chat_template(messages+[{"role":"assistant","content":r["output"]}],tokenize=True)
        if full[:len(prefix)]!=prefix or len(full)>4096 or len(full)<=len(prefix): return {"input_ids":[],"labels":[]}
        return {"input_ids":full,"labels":[-100]*len(prefix)+full[len(prefix):]}
    ds=load_dataset("json",data_files=a.data,split="train")
    ds=ds.map(encode,remove_columns=ds.column_names).filter(lambda r:len(r["input_ids"])>0)
    if not len(ds): raise RuntimeError("No eligible training examples")
    trainer=Trainer(model=model,args=TrainingArguments(output_dir=a.output,max_steps=a.steps,per_device_train_batch_size=1,gradient_accumulation_steps=8,learning_rate=2e-4,bf16=True,logging_steps=5,save_steps=50,report_to="none"),train_dataset=ds,data_collator=DataCollatorForSeq2Seq(tok,padding=True,label_pad_token_id=-100))
    result=trainer.train()
    model.save_pretrained(a.output)
    tok.save_pretrained(a.output)
    Path(a.output,"metrics.json").write_text(json.dumps(result.metrics))
if __name__=="__main__": main()
