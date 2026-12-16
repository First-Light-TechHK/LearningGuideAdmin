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
function App({locale}:{locale:string}) {
  const [html,setHtml]=useState('<p>Read this passage.</p><p><img src="/api/backoffice/courses/course/media/old" alt="Picture"></p>');
  return <TextEditor locale={locale} language={locale} courseId="course" value={html} onChange={setHtml} exhibits={exhibits} onImportDocx={async()=>null} onNotice={()=>{}}/>;
}
Object.assign(window,{mount:(locale:string)=>flushSync(()=>root.render(<App key={locale} locale={locale}/>))});
if (location.pathname === '/preview') root.render(<PreviewRichText courseId="course" token="test" language="en-GB"
  content={{id:'text',type:'text',html:'<p onclick="window.compromised=1"><span data-exhibit-card="e1">Open diagram</span><span data-exhibit-card="missing">Missing</span><img src="https://outside.test/x" onerror="window.compromised=2"></p><script>window.compromised=3</script>',
  nodes:[{id:'e1',title:'Diagram',type:'image',url:'/api/portal/v1/media/course/assets/picture'}]}}/>);
