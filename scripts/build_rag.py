#!/usr/bin/env python3
"""Build a local BM25 passage index from PDFs; no external calls or credentials."""
import argparse, collections, concurrent.futures, gzip, hashlib, json, math, re, subprocess, unicodedata
from pathlib import Path

STOP=set('a an the and or of to in on for from with by as at is are was were be been being it its this that these those what which how when where why can could should would do does did have has had not no yes about according using use into than then their there they you your we our if only also que de del la el los las un una en y o para por con como cual se es son le al'.split())
def terms(text):
 s=unicodedata.normalize('NFKD',text.lower())
 s=''.join(c for c in s if not unicodedata.combining(c))
 return [w for w in re.findall(r'[a-z0-9]+(?:-[a-z0-9]+)*',s.replace('_',' ')) if len(w)>1 and w not in STOP]

def chunks(text, size=2200, overlap=360):
 text='\n'.join(re.sub(r'[ \t]+',' ',line).strip() for line in text.replace('\u00ad','').splitlines())
 text=re.sub(r'\n{3,}','\n\n',text).strip()
 if len(re.sub(r'[^A-Za-z]','',text))<45: return []
 result=[]; start=0
 while start<len(text):
  end=min(start+size,len(text))
  if end<len(text):
   boundary=text.rfind('\n',start+size//2,end)
   if boundary<0: boundary=text.rfind(' ',start+size//2,end)
   if boundary>start: end=boundary
  result.append(text[start:end].strip())
  if end==len(text): break
  start=max(start+1,end-overlap)
 return result

def inspect(path):
 raw=path.read_bytes(); digest=hashlib.sha256(raw).hexdigest()
 text=subprocess.run(['pdftotext','-layout',str(path),'-'],check=True,capture_output=True).stdout.decode('utf-8','replace')
 info=subprocess.run(['pdfinfo',str(path)],check=True,capture_output=True,text=True).stdout
 pages=int(re.search(r'^Pages:\s+(\d+)',info,re.M).group(1))
 split=text.split('\f')
 if len(split)>pages and not split[-1].strip(): split.pop()
 if len(split)!=pages: raise ValueError(f'Page mismatch: {path.name}')
 identifier=path.stem.split('_')[0] if re.match(r'^[A-Z]{3}-\d{3}_',path.name) else 'BLD-'+digest[:10]
 collection='building-details' if path.parent.name=='Grandlund' else 'technical-manuals'
 title=path.stem.replace('_',' ')
 doc={'id':identifier,'filename':path.name,'title':title,'collection':collection,'pages':pages,'sha256':digest}
 rows=[]
 for n,page in enumerate(split,1):
  for part,chunk in enumerate(chunks(page),1):
   rows.append({'id':f'{identifier}-p{n}-{part}','documentId':identifier,'filename':path.name,'title':title,'page':n,'part':part,'text':chunk,'collection':collection})
 return doc,rows

def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('corpus',type=Path);p.add_argument('--output',type=Path,default=Path('data'));args=p.parse_args()
 files=sorted(args.corpus.rglob('*.pdf'))
 if not files: raise ValueError('No PDFs found')
 docs=[]; rows=[]
 with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
  for doc,passages in pool.map(inspect,files): docs.append(doc); rows.extend(passages)
 ids=[d['id'] for d in docs]
 if len(ids)!=len(set(ids)): raise ValueError('Duplicate document IDs')
 postings=collections.defaultdict(list); lengths=[]
 for i,row in enumerate(rows):
  body=terms(row['text']); title=terms(row['filename'])
  counts=collections.Counter(body)
  for token in title: counts[token]+=2
  lengths.append(len(body)+2*len(title))
  for token,freq in counts.items(): postings[token].extend([i,freq])
 revision=hashlib.sha256(''.join(d['sha256'] for d in docs).encode()).hexdigest()[:16]
 manifest={'version':2,'revision':revision,'builtAt':'2026-12-01','method':'BM25','chunkCharacters':2200,'overlapCharacters':360,'documents':docs,'documentCount':len(docs),'pageCount':sum(d['pages'] for d in docs),'passageCount':len(rows),'collections':dict(collections.Counter(d['collection'] for d in docs)),'tokenization':'Unicode-folded lexical terms; English and Spanish stopwords. No embedding or model calls.'}
 payload={'manifest':manifest,'passages':rows,'lengths':lengths,'averageLength':sum(lengths)/len(lengths),'postings':dict(postings)}
 args.output.mkdir(parents=True,exist_ok=True)
 with gzip.GzipFile(filename=str(args.output/'rag-index.json.gz'),mode='wb',mtime=0) as f: f.write(json.dumps(payload,ensure_ascii=False,separators=(',',':')).encode())
 (args.output/'corpus-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 print(json.dumps({k:v for k,v in manifest.items() if k!='documents'},indent=2))
 print('Index bytes:',(args.output/'rag-index.json.gz').stat().st_size)
if __name__=='__main__':main()
