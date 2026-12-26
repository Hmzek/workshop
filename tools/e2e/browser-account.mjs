import { assert, closePage, tokens } from "./harness.mjs";

export async function checkAccountMenu({ browser, base, observePage, check }) {
  await check("account menu keeps the narrow header readable and logout deliberate", async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: "reduce" });
    await observePage(page);
    await page.addInitScript((token) => localStorage.setItem("cw_session_token", token), tokens.author);
    await page.goto(`${base}/`, { waitUntil: "networkidle" });
    const trigger = page.getByRole("button", { name: /^账号菜单/ });
    const inbox = page.getByRole("button", { name: /^收件箱/ });
    const submissionToken = page.getByRole("button", { name: "投稿令牌" });
    const logout = page.getByRole("button", { name: "退出登录" });
    await trigger.waitFor();
    assert(
      await page.locator(".site-header h1").evaluate((title) => {
        const brand = title.closest(".header-brand");
        return (
          title.scrollWidth <= title.clientWidth &&
          title.getBoundingClientRect().right <= brand.getBoundingClientRect().right
        );
      }),
      "full Workshop title fits in the brand area",
    );
    assert(!(await logout.isVisible()), "logout is not a top-level action");
    await trigger.press("Enter");
    await page.keyboard.press("Tab");
    await inbox.waitFor();
    assert(await inbox.evaluate((el) => el === document.activeElement), "first Tab reaches inbox");
    await page.keyboard.press("Tab");
    await submissionToken.waitFor();
    assert(
      await submissionToken.evaluate((el) => el === document.activeElement),
      "second Tab reaches submission token",
    );
    await page.keyboard.press("Tab");
    await logout.waitFor();
    assert(await logout.evaluate((el) => el === document.activeElement), "third Tab reaches logout");
    await page.keyboard.press("Escape");
    assert(await trigger.evaluate((el) => el === document.activeElement), "Escape restores avatar focus");
    await trigger.click();
    await logout.waitFor();
    await page.locator(".header-brand").click();
    await logout.waitFor({ state: "hidden" });
    await closePage(page);
  });
}

export async function checkTokenClipboard({ browser, base, observePage, check }) {
  await check("a rejected clipboard write cannot copy a token after its dialog closes", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    try {
      await observePage(page);
      await page.addInitScript((token) => localStorage.setItem("cw_session_token", token), tokens.author);
      await page.goto(base);
      const dialog = page.getByRole("dialog", { name: "作者投稿令牌", exact: true });
      const open = async () => {
        await page.getByRole("button", { name: /^账号菜单/ }).click();
        await page.getByRole("button", { name: "投稿令牌", exact: true }).click();
      };
      await open();
      await dialog.getByRole("button", { name: "生成投稿令牌", exact: true }).click();
      const revealed = dialog.getByText(/新令牌已生成/);
      await revealed.waitFor();
      await page.evaluate(() => {
        window.pendingCopy = Promise.withResolvers();
        window.fallbackCopies = 0;
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: () => {
              window.copyStarted = true;
              return window.pendingCopy.promise;
            },
          },
        });
        document.execCommand = (command) => {
          if (command === "copy") window.fallbackCopies++;
          return false;
        };
      });
      await dialog.getByRole("button", { name: "复制", exact: true }).first().click();
      await page.waitForFunction(() => window.copyStarted);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.evaluate(() => window.pendingCopy.reject(new Error("clipboard denied")));
      await open();
      await dialog.getByRole("button", { name: "吊销令牌", exact: true }).waitFor();
      assert(!(await revealed.isVisible()), "the plaintext is only shown once");
      assert((await page.evaluate(() => window.fallbackCopies)) === 0, "no fallback copy after close");
      await dialog.getByRole("button", { name: "吊销令牌", exact: true }).click();
      await dialog.getByRole("button", { name: "确认吊销", exact: true }).click();
      await dialog.getByRole("button", { name: "生成投稿令牌", exact: true }).waitFor();
    } finally {
      await closePage(page);
    }
  });
}
