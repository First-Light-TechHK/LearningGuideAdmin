import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {TextEditor} from '../src/backoffice/pages/course-editor/TextEditor';
import {PreviewRichText} from '../src/backoffice/pages/PreviewRichText';
const root=createRoot(document.getElementById('root')!);
const exhibits=[
  {id:'e1',code:'E001',type:'IMAGE',media:null,thumbnail:null,localized:{'en-GB':{title:'Diagram'},'zh-CN':{title:'图示'}}},
  {id:'e2',code:'E002',type:'VIDEO',media:null,thumbnail:null,localized:{'en-GB':{title:'Video'},'zh-CN':{title:'视频'}}},
];
export function App({locale, initial}:{locale:string; initial?:string}) {
  const [html,setHtml]=useState(initial ?? '<p>Read this passage.</p><p><img src="/api/backoffice/courses/course/media/old" alt="Picture"></p><p>Compare the diagram.</p>');
  return <TextEditor locale={locale} language={locale} courseId="course" value={html} onChange={value=>{Object.assign(window,{savedHtml:value});setHtml(value)}} exhibits={exhibits} onImportDocx={async()=>null} onNotice={message=>{const w=window as Window & {notices?:string[]}; (w.notices ??= []).push(message)}}/>;
}
let revision=0;
Object.assign(window,{mount:(locale:string,initial?:string)=>flushSync(()=>root.render(<App key={++revision} locale={locale} initial={initial}/>))});
if (location.pathname === '/preview') root.render(<PreviewRichText courseId="course" token="test" language="en-GB"
  content={{id:'text',type:'text',html:'<p onclick="window.compromised=1"><span data-exhibit-card="e1">Open diagram</span><span data-exhibit-card="missing">Missing</span><img src="https://outside.test/x" onerror="window.compromised=2"></p><script>window.compromised=3</script>',
  nodes:[{id:'e1',title:'Diagram',type:'image',url:'/api/portal/v1/media/course/assets/picture'}]}}/>);
