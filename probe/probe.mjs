// One-off check: does DTEK's bot protection refuse GitHub's servers on other regions' pages too?
// One page load per site, no retries.
import puppeteer from "puppeteer";
const SITES = {
  "odesa (dtek-oem)": "https://www.dtek-oem.com.ua/ua/shutdowns",
  "dnipro (dtek-dnem)": "https://www.dtek-dnem.com.ua/ua/shutdowns",
};
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"], ignoreDefaultArgs: ["--enable-automation"] });
for (const [name, url] of Object.entries(SITES)) {
  const page = await browser.newPage();
  let http = null;
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    http = resp ? resp.status() : null;
    await new Promise((r) => setTimeout(r, 20_000));
    const r = await page.evaluate(() => ({
      title: document.title.slice(0, 80),
      has_schedule: typeof DisconSchedule !== "undefined" && DisconSchedule.streets !== undefined,
      incapsula_frame: !!document.querySelector('iframe[src*="_Incapsula_Resource"]'),
      text: (document.body ? document.body.innerText : "").replace(/\s+/g, " ").trim().slice(0, 200),
    }));
    console.log("RESULT", JSON.stringify({ name, http, ...r }));
  } catch (e) {
    console.log("RESULT", JSON.stringify({ name, http, error: String(e.message || e).slice(0, 200) }));
  }
  await page.close();
}
await browser.close();
