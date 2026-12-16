import { chromium } from "playwright-core"
const b=await chromium.launch({channel:"chrome",headless:false,args:["--window-position=-2400,0"]});const p=await (await b.newContext({viewport:{width:1400,height:1000}})).newPage();p.setDefaultTimeout(180000)
for(const [n,u,f] of [["a","evan-applegate",false],["b","landmarks",true]]){await p.goto("http://localhost:46874/docs/features/"+u);await p.waitForTimeout(5000);if(f)await p.locator("img[src*=roof-shapes]").first().scrollIntoViewIfNeeded();else await p.mouse.wheel(0,450);await p.waitForTimeout(2500);await p.screenshot({path:`slides/zr-${n}.png`})}
await b.close()
