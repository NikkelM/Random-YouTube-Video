// Puppeteer browser tests that install the extension and therefore require a headful browser.
import expect from "expect.js";
import puppeteer from "puppeteer";
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe("headful compatibility", function () {
	this.timeout(30000);

	context("installed extension", function () {
		let browser, page;

		before(async () => {
			const extensionPath = join(__dirname, "../../dist/chromium");

			browser = await puppeteer.launch({
				headless: false, // Extensions only work in head-full mode
				args: [
					`--disable-extensions-except=${extensionPath}`,
					`--load-extension=${extensionPath}`,
					'--no-sandbox'
				],
				executablePath: process.env.PUPPETEER_EXEC_PATH,
			});
			page = await browser.newPage();

			// Set the SOCS cookie for YouTube (cookie banner)
			await page.setCookie({
				'name': 'SOCS',
				'value': 'CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg', // base64 encoded value
				'domain': '.youtube.com',
				'path': '/',
				'secure': true,
				'httpOnly': false
			});
		});

		after(async () => {
			await browser.close();
		});

		afterEach(async () => {
			await page.close();
			page = await browser.newPage();
		});

		function getExtensionWorker() {
			return browser.waitForTarget(target =>
				target.type() === "service_worker" && target.url().startsWith("chrome-extension://") && target.url().endsWith("/background.js")
			);
		}

		it('should answer the first shuffle messages after the service worker stops', async function () {
			const extensionWorker = await getExtensionWorker();
			await page.goto(new URL("/manifest.json", extensionWorker.url()).href);
			await page.waitForFunction(() => chrome.runtime.sendMessage({ command: "connectionTest" }).then(
				response => response === "Connection to background script successful.",
				() => false
			), { polling: 100, timeout: 5000 });
			await page.evaluate(() => chrome.storage.sync.set({
				useCustomApiKeyOption: true,
				customYoutubeApiKey: "test-key"
			}));
			try {
				await (await extensionWorker.worker()).close();
				const [connection, key] = await page.evaluate(() => Promise.all([
					chrome.runtime.sendMessage({ command: "connectionTest" }),
					chrome.runtime.sendMessage({ command: "getAPIKey", data: { useAPIKeyAtIndex: null } })
				]));
				expect(connection).to.be("Connection to background script successful.");
				expect(key).to.eql({ APIKey: "test-key", isCustomKey: true, keyIndex: null });
			} finally {
				await page.evaluate(() => chrome.storage.sync.set({
					useCustomApiKeyOption: false,
					customYoutubeApiKey: null
				}));
			}
		});

		it('should display and switch changelog versions while offline', async function () {
			const extensionWorker = await getExtensionWorker();
			await page.setOfflineMode(true);
			await page.goto(new URL("/html/changelog.html", extensionWorker.url()).href);
			await page.waitForSelector("#belowHeadingDiv:not(.hidden) #changelogDiv li", { timeout: 5000 });

			const olderVersion = await page.$eval("#chooseChangelogVersionDropdown", dropdown =>
				Array.from(dropdown.options).find(option => option.value !== dropdown.value)?.value
			);
			expect(olderVersion).to.be.a("string");
			await page.select("#chooseChangelogVersionDropdown", olderVersion);
			expect(await page.$eval("#whatsNewHeader", heading => heading.textContent)).to.be(`What's new in ${olderVersion}:`);
		});

		it('should insert the shuffle button into channel pages', async function () {
			await page.goto("https://www.youtube.com/@RickAstleyYT");

			await page.waitForSelector("#youtube-random-video-large-shuffle-button-channel");
			const shuffleButton = await page.$("#youtube-random-video-large-shuffle-button-channel");

			expect(shuffleButton).to.not.be(null);
		});

		it('should insert the shuffle button into video pages', async function () {
			await page.goto("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

			await page.waitForSelector("#youtube-random-video-large-shuffle-button-video");
			const shuffleButton = await page.$("#youtube-random-video-large-shuffle-button-video");

			expect(shuffleButton).to.not.be(null);
		});

		it('should insert the shuffle button into shorts pages', async function () {
			await page.goto("https://www.youtube.com/shorts/vOSD7vSreXA");

			await page.waitForSelector("#youtube-random-video-small-shuffle-button-short");
			const shuffleButton = await page.$("#youtube-random-video-small-shuffle-button-short");

			expect(shuffleButton).to.not.be(null);

			// The button has to end up inside the action bar of the short being watched, not just somewhere on the page
			const placement = await page.evaluate(() => {
				const button = document.querySelector("#youtube-random-video-small-shuffle-button-short");
				const actionContainer = button?.parentElement;
				const boundingRect = button?.getBoundingClientRect();

				return {
					insideReelRenderer: Boolean(button?.closest("ytd-reel-video-renderer, ytd-reel-video-renderer-cow")),
					containerHoldsNativeButtons: (actionContainer?.children.length ?? 0) > 1,
					isVisible: boundingRect ? boundingRect.width > 0 && boundingRect.height > 0 : false
				};
			});

			expect(placement.insideReelRenderer).to.be(true);
			expect(placement.containerHoldsNativeButtons).to.be(true);
			expect(placement.isVisible).to.be(true);
		});
	});
});