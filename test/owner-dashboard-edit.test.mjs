import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramApi } from '../src/telegram.mjs';
import { handleUpdate } from '../src/app.mjs';

const id=12345;
const update={update_id:100, callback_query:{id:'callback',data:'help',from:{id},message:{message_id:22,chat:{id,type:'private'}}}};
const cases=[
  ['unchanged Telegram edit', {description:'Bad Request: message is not modified: same text'}, 0],
  ['confirmed missing dashboard', {description:'Bad Request: message to edit not found'}, 1],
  ['unrelated edit rejection', {description:'Bad Request: invalid markup'}, 0],
  ['ambiguous transport failure', new Error('timed out'), 0],
];
for (const [label,result,sends] of cases) test(label,async (t)=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    const method=new URL(url).pathname.split('/').at(-1);
    calls.push({method,body:JSON.parse(options.body)});
    if(method==='editMessageText'){
      if(result instanceof Error) throw result;
      return Response.json({ok:false,error_code:400,description:result.description},{status:400});
    }
    return Response.json({ok:true,result:true});
  });
  await handleUpdate(update,{api:new TelegramApi('test'),ownerId:String(id),store:{},orders:{}});
  assert.equal(calls.filter(x=>x.method==='answerCallbackQuery').length,1);
  assert.equal(calls.filter(x=>x.method==='editMessageText').length,1);
  assert.equal(calls.find(x=>x.method==='editMessageText').body.message_id,22);
  assert.equal(calls.filter(x=>x.method==='sendMessage').length,sends);
});
