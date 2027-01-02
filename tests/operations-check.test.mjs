import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {events, schedule, inspectRuns, inspectStripe, inspectEmail} from "../scripts/operations-check.mjs";

const now = Date.now();
const log = (job, age, attention=false) => JSON.stringify({event:"marketplace_job", job, status:200,
  attention, finishedAt:new Date(now - age * 60000).toISOString()});

test("schedule is disabled, staggered and matches real job handlers", () => {
  const slots = new Set();
  assert.equal(schedule.length, 5);
  for (const entry of schedule) {
    assert.equal(entry.enabled, false);
    assert.match(readFileSync("app"+entry.path+"/route.ts","utf8"), new RegExp("export async function " + entry.method));
    for (const slot of entry.cronUTC.split(" ")[0].split(",")) {
      assert.ok(!slots.has(slot));
      slots.add(slot);
    }
  }
});

test("latest completion wins regardless of log order and missed intervals alert", async () => {
  const rows = await inspectRuns([log("checkout",1), log("checkout",2,true), log("settlement",30),
    log("returns",1,true), log("returns",1)],now);
  assert.deepEqual(rows.map(r=>r.state),["healthy","review","overdue","missing","missing"]);
  await assert.rejects(inspectRuns([log("returns",-1)],now));
});

test("invalid logs do not expose private input", () => {
  const result = spawnSync(process.execPath,["scripts/operations-check.mjs","jobs"],{input:"secret-canary",encoding:"utf8"});
  assert.equal(result.status,1);
  assert.doesNotMatch(result.stderr+result.stdout,/secret-canary/);
});

function provider(records) {
  return async (url,options) => {
    assert.equal(options.method,"GET");
    assert.equal(options.redirect,"error");
    assert.ok(Object.hasOwn(records,url));
    return Response.json(records[url]);
  };
}

const env = { AUDIT_STRIPE_KEY:"rk_live_fixture", AUDIT_STRIPE_ACCOUNT:"acct_fixture", NEXT_PUBLIC_SITE_URL:"https://outfitinabag.com" };
const stripe = "https://api.stripe.com/v1/";
const endpoints = Object.entries(events).map(([route,enabled_events])=>({enabled_events,livemode:true,status:"enabled",
  url:env.NEXT_PUBLIC_SITE_URL+"/api/stripe/"+route}));
function mockStripe(data=endpoints,live=true) {
  return provider({
    [stripe+"account"]:{id:"acct_fixture",charges_enabled:true,payouts_enabled:true,details_submitted:true},
    [stripe+"balance"]:{livemode:live},
    [stripe+"webhook_endpoints?limit=100"]:{data,has_more:false},
  });
}

test("Stripe event inventory follows both handlers", async () => {
  for (const [route,required] of Object.entries(events)) {
    const source = readFileSync("app/api/stripe/"+route+"/route.ts","utf8");
    assert.deepEqual(new Set([...source.matchAll(/event\.type === "([^"]+)"/g)].map(m=>m[1])),new Set(required));
  }
  assert.deepEqual(await inspectStripe(env,mockStripe()),[]);
  for (const data of [[],[...endpoints,endpoints[0]],[endpoints[0],{...endpoints[1],enabled_events:[]}]]){
    assert.ok((await inspectStripe(env,mockStripe(data))).length);
  }
  assert.ok((await inspectStripe(env,mockStripe(endpoints,false))).length);
  await assert.rejects(inspectStripe({...env,AUDIT_STRIPE_ACCOUNT:"acct_wrong"},mockStripe()));
});

test("no provider call for Preview, unrestricted keys or untrusted sites", async () => {
  let calls=0;
  for (const override of [{VERCEL_ENV:"preview"},{AUDIT_STRIPE_KEY:"sk_live_fixture"},{NEXT_PUBLIC_SITE_URL:"https://other.invalid"}]) {
    await assert.rejects(inspectStripe({...env,...override},async()=>{calls++;}));
  }
  assert.equal(calls,0);
});

test("single-message lookup distinguishes delivery from acceptance, bounce and wrong recipient", async () => {
  const mail = {AUDIT_MESSAGE_ID:"00000000-0000-0000-0000-000000000001",AUDIT_RESEND_KEY:"re_fixture",
    AUDIT_FROM:"sender@fixture.invalid",AUDIT_RECIPIENT:"recipient@fixture.invalid",AUDIT_SUBJECT:"Order confirmed"};
  const mock = (last_event,to=[mail.AUDIT_RECIPIENT]) => provider({
    ["https://api.resend.com/emails/"+mail.AUDIT_MESSAGE_ID]:{id:mail.AUDIT_MESSAGE_ID,from:mail.AUDIT_FROM,
      subject:mail.AUDIT_SUBJECT,to,last_event},
  });
  assert.deepEqual(await inspectEmail(mail,mock("delivered")),[]);
  for (const state of ["sent","bounced","failed","complained",null]) assert.ok((await inspectEmail(mail,mock(state))).length);
  await assert.rejects(inspectEmail(mail,mock("delivered",["other@fixture.invalid"])));
});

test("a completion created while reading the stream is current", async () => {
  async function* stream() {
    await new Promise(resolve => setTimeout(resolve, 15));
    yield JSON.stringify({event:"marketplace_job",job:"checkout",status:200,attention:false,finishedAt:new Date().toISOString()});
  }
  assert.equal((await inspectRuns(stream()))[0].state,"healthy");
});
