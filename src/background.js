// Background service worker for the extension, which is run ("started") on extension initialization
// Handles communication between the extension and the content script as well as Firebase interactions
import { configSync, configSyncReady, setSyncStorageValue } from "./chromeStorage.js";
import { isFirefox, firebaseConfig } from "./config.js";
import { getApp, getApps, initializeApp } from "firebase/app";
import { getDatabase, ref, child, update, get } from "firebase/database";
// We need to import utils.js to get the console re-routing function
import { versionIsOlderThan } from "./utils.js";

// Disabled imports while the news feature is disabled to keep bundle size small
// Re-enabling the feature also needs its page built and copied again in webpack.common.cjs, and its config keys restored in config.js
// import { setSessionStorageValue } from "./chromeStorage.js";
// import { getFirestore, query, collection, getDocs, orderBy, limit, where } from "firebase/firestore";

// ---------- Initialization/Chrome event listeners ----------
// ---------- Firebase ----------
const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
const firebase = getDatabase(app);
// const firestore = getFirestore(app);

// Check whether a new version was installed
async function initExtension() {
	const manifestData = chrome.runtime.getManifest();
	if (configSync.previousVersion === null) {
		console.log(`Extension was installed for the first time (v${manifestData.version})`, true);
		await setSyncStorageValue("previousVersion", manifestData.version);
		const welcomeUrl = chrome.runtime.getURL("html/welcome.html");
		await chrome.tabs.create({ url: welcomeUrl });
	} else if (isFirefox && !await browser.permissions.contains({ origins: ["*://*.youtube.com/*"] })) {
		console.log("The extension is running in Firefox and does not have the required permissions.");
		const welcomeUrl = chrome.runtime.getURL("html/welcome.html");
		await chrome.tabs.create({ url: welcomeUrl });
	}
	// 3.0.0 introduced the previousVersion config value, so the update would not be handled correctly here
	if (versionIsOlderThan(configSync.previousVersion, manifestData.version) || configSync.previousVersion === "3.0.0") {
		await handleExtensionUpdate(manifestData, configSync.previousVersion);
	}

	await checkLocalStorageCapacity();
	// TODO: Temporarily disabled due to too many read operations, need to investigate why
	// await checkForAndShowNews();
}

// Make sure we are not using too much local storage
async function checkLocalStorageCapacity() {
	// If over 90% of the storage quota for playlists is used, remove playlists that have not been accessed in a long time
	const utilizedStorage = isFirefox ? JSON.stringify(await chrome.storage.local.get()).length : await chrome.storage.local.getBytesInUse();
	// Firefox does not offer a way to get the maximum local storage capacity, so we use 5MB as per the documentation
	const maxLocalStorage = isFirefox ? 5000000 : chrome.storage.local.QUOTA_BYTES;

	console.log(`${((utilizedStorage / maxLocalStorage) * 100).toFixed(2)}% of local storage is used. (${utilizedStorage}/${maxLocalStorage} bytes)`, true);

	if (maxLocalStorage * 0.9 < utilizedStorage) {
		console.log("Local storage is over 90% utilized. Removing playlists that have not been accessed the longest to free up some space...", true);

		// Get all playlists from local storage
		const localStorageContents = await chrome.storage.local.get();

		// We only need the keys that hold playlists, which is signified by the existence of the "videos" sub-key
		const allPlaylists = Object.fromEntries(Object.entries(localStorageContents).filter(([, playlist]) => playlist["videos"]));

		// Sort the playlists by lastAccessedLocally value
		const sortedPlaylists = Object.entries(allPlaylists).sort((a, b) => {
			return new Date(b[1]["lastAccessedLocally"] ?? 0) - new Date(a[1]["lastAccessedLocally"] ?? 0);
		});

		// Remove the 20% of playlists that have not been accessed the longest
		const playlistsToRemove = sortedPlaylists.slice(Math.floor(sortedPlaylists.length * 0.8));
		for (const [playlistId] of playlistsToRemove) {
			console.log(`Removing playlist ${playlistId} from local storage...`, true);
			chrome.storage.local.remove(playlistId);
		}
	}
}

async function handleExtensionUpdate(manifestData, previousVersion) {
	console.log(`Extension was successfully updated to version v${manifestData.version}`, true);
	await setSyncStorageValue("previousVersion", manifestData.version);

	// Handle changes that may be specific to a certain version change
	await handleVersionSpecificUpdates(previousVersion);

	// This variable indicates if the local storage should be cleared when updating to the newest version
	// Should only be true if changes were made to the data structure, requiring users to get the new data format from the database
	// Provide reason for clearing if applicable
	// Reason: N/A
	// Version before change: N/A
	const clearLocalStorageOnUpdate = false;

	if (clearLocalStorageOnUpdate) {
		console.log("The storage structure has changed and local storage must be reset. Clearing...", true);
		await chrome.storage.local.clear();
	}
}

async function handleVersionSpecificUpdates(previousVersion) {
	// v3.0.1 changed the data type for the shuffleIgnoreShortsOption from boolean to number
	if (versionIsOlderThan(previousVersion, "3.0.1")) {
		console.log("Updating sync storage to v3.0.1 format...", true);
		const syncStorageContents = await chrome.storage.sync.get();
		if (syncStorageContents["shuffleIgnoreShortsOption"] == true) {
			await setSyncStorageValue("shuffleIgnoreShortsOption", 2);
		} else {
			await setSyncStorageValue("shuffleIgnoreShortsOption", 1);
		}
	}

	// v1.5.0 renamed some keys in the channelSettings object
	if (versionIsOlderThan(previousVersion, "1.5.0")) {
		console.log("Updating channelSettings to v1.5.0 format...", true);

		let configSyncValues = await chrome.storage.sync.get();

		// For each object entry in channelSettings that has the "shufflePercentage" item, rename it to "percentageValue" and add a new key "activeOption": "percentageOption"
		for (const [, channelSetting] of Object.entries(configSyncValues["channelSettings"])) {
			if (channelSetting["shufflePercentage"]) {
				channelSetting["percentageValue"] = channelSetting["shufflePercentage"];
				channelSetting["activeOption"] = "percentageOption";
				delete channelSetting["shufflePercentage"];
			}
		}
		await setSyncStorageValue("channelSettings", configSyncValues["channelSettings"]);
	}

	// v1.3.0 removed the "youtubeAPIKey" key from local storage, which was replaced by the "youtubeAPIKeys" key
	if (versionIsOlderThan(previousVersion, "1.3.0")) {
		console.log("Updating local storage to v1.3.0 format...", true);
		const localStorageContents = await chrome.storage.local.get();
		// Delete the youtubeAPIKey from local storage if it exists
		if (localStorageContents["youtubeAPIKey"]) {
			await chrome.storage.local.remove("youtubeAPIKey");
		}
	}
}

// The shuffling page will open a port when it is started
// By default, the port closing will cause the service worker to be reloaded, as this will fix a freezing issue
let shufflingPageIsShuffling = false;
chrome.runtime.onConnect.addListener(function (port) {
	if (port.name === "shufflingPage") {
		shufflingPageIsShuffling = true;
		port.onDisconnect.addListener(reloadServiceWorker);

		port.onMessage.addListener(function (msg) {
			if (msg.command === "shuffleComplete") {
				shufflingPageIsShuffling = false;
				port.onDisconnect.removeListener(reloadServiceWorker);
			}
		});
	}
});

// This will reload the service worker, which will invalidate the extension context for all YouTube tabs
function reloadServiceWorker() {
	console.log("Shuffling page was closed before the shuffle was completed. Reloading service worker to prevent freezing...", true);
	chrome.runtime.reload();
}

// ---------- Message handler ----------
// Register synchronously so Chrome can deliver the first message after starting the worker
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
	backgroundReady.then(() => handleMessage(request, sendResponse)).catch(error => {
		console.error(`Background request "${request?.command}" failed:`, error);
		sendResponse({ backgroundError: error?.message ?? String(error) });
	});
	return true;
});

const backgroundReady = configSyncReady.then(initExtension);
backgroundReady.catch(error => console.error("Could not initialize the extension background:", error));

function handleMessage(request, sendResponse) {
	switch (request.command) {
		// Simple connection test from the content script
		case "connectionTest":
			sendResponse("Connection to background script successful.");
			break;
		// Tries to get a playlist from Firebase
		case "getPlaylistFromDB":
			// If the database cannot be reached we act as if the playlist is not in it, so the shuffle falls back to the YouTube API
			respondWithFallback(readDataOnce('uploadsPlaylists/' + request.data), sendResponse, null);
			break;
		// Reads only the timestamps of a playlist, which tell us whether the whole playlist has to be downloaded
		case "getPlaylistTimestampsFromDB":
			respondWithFallback(readPlaylistTimestamps('uploadsPlaylists/' + request.data), sendResponse, null);
			break;
		// Updates a playlist in Firebase, adding new videos and removing videos that cannot be watched any more
		case "updatePlaylistInfoInDB":
			respondWithResult(updatePlaylistInfoInDB('uploadsPlaylists/' + request.data.key, request.data.val, request.data.videosToDelete), sendResponse);
			break;
		// Gets an API key depending on user settings
		case "getAPIKey":
			respondWithFallback(getAPIKey(false, request.data.useAPIKeyAtIndex), sendResponse, { APIKey: null, isCustomKey: false, keyIndex: null });
			break;
		// Gets the default API keys saved in the database
		case "getDefaultAPIKeys":
			respondWithFallback(getAPIKey(true, null), sendResponse, { APIKey: null, isCustomKey: false, keyIndex: null });
			break;
		case "getCurrentTabId":
			respondWithFallback(getCurrentTabId(), sendResponse, null);
			break;
		case "getAllYouTubeTabs":
			respondWithFallback(getAllYouTubeTabs(), sendResponse, []);
			break;
		case "openVideoInTabWithId":
			respondWithFallback(openVideoInTabWithId(request.data.tabId, request.data.videoUrl), sendResponse, false);
			break;
		case "getShufflingPageShuffleStatus":
			sendResponse(shufflingPageIsShuffling);
			break;
		default:
			console.log(`Unknown command: ${request.command} (service worker). Hopefully another message listener will handle it.`);
			sendResponse(`Unknown command: ${request.command} (service worker). Hopefully another message listener will handle it.`);
			break;
	}
}

// ---------- Firebase ----------
// Answers a message with a fallback value if the promise rejects
// Without this the message would never be answered, leaving the sender waiting for a response that can never arrive
function respondWithFallback(promise, sendResponse, fallbackValue) {
	promise
		.then(sendResponse)
		.catch((error) => {
			console.log(`A request to the service worker failed, continuing without its result: ${error?.message ?? error}`, true);
			sendResponse(fallbackValue);
		});
}

// Answers a message with the result of a database write, so that a failed write is never reported as a success
function respondWithResult(writePromise, sendResponse) {
	writePromise
		.then(sendResponse)
		.catch((error) => {
			console.log(`A database write failed: ${error?.message ?? error}`, true);
			sendResponse({ error: error?.message ?? "Unknown error" });
		});
}

// Interact with Firestore and get the latest news
// createdAt is a custom field
// Disabled together with the imports at the top of the file while the news feature is disabled to keep bundle size small
// async function checkForAndShowNews() {
// 	if (configSync.nextNewsCheckTime >= Date.now()) {
// 		console.log(`Skipping news check until ${new Date(configSync.nextNewsCheckTime).toLocaleString()}`);
// 		return;
// 	}
//
// 	const q = query(
// 		collection(firestore, "news"),
// 		where("published", "==", true),
// 		orderBy("createdAt", "desc"),
// 		limit(1)
// 	);
//
// 	const querySnapshot = await getDocs(q);
// 	if (querySnapshot.empty) {
// 		console.log("No published news articles found in the database.");
// 		return;
// 	}
//
// 	const doc = querySnapshot.docs[0];
// 	const news = {
// 		id: doc.id,
// 		...doc.data()
// 	};
//
// 	// Set the next time to check for news to tomorrow
// 	await setSyncStorageValue("nextNewsCheckTime", new Date(new Date().setHours(24, 0, 0, 0)).getTime());
//
// 	// Check if the published flag is true, and if the user has not viewed this news article yet, indicated through the lastViewedNewsId
// 	if (news && news.published && news.id !== configSync.lastViewedNewsId) {
// 		setSyncStorageValue("lastViewedNewsId", news.id);
// 		await setSessionStorageValue("news", news);
// 		chrome.tabs.create({ url: "html/breakingNews.html" });
// 	}
// }

async function updatePlaylistInfoInDB(playlistId, playlistInfo, videosToDelete = []) {
	// Every playlist is required to have this timestamp, so reading it is enough to find out whether the playlist exists
	const playlistExists = Boolean(await readDataOnce(playlistId + "/lastUpdatedDBAt"));

	if (!playlistExists) {
		console.log("Setting playlistInfo in the database...");
		// The playlist does not exist yet, so we can safely set all of it at once
		await update(ref(firebase, playlistId), playlistInfo);
	} else {
		console.log("Updating playlistInfo in the database...");

		// Everything is sent as one atomic update, so nobody can read the new metadata together with the old videos
		const playlistUpdates = Object.fromEntries(Object.entries(playlistInfo).filter(([key]) => (key !== "videos")));

		// Only touch the videos we know about, so videos added by someone else in the meantime are never lost
		for (const [videoId, uploadTime] of Object.entries(playlistInfo.videos ?? {})) {
			playlistUpdates[`videos/${videoId}`] = uploadTime;
		}

		// Setting a video to null removes that single video from the database
		for (const videoId of videosToDelete ?? []) {
			playlistUpdates[`videos/${videoId}`] = null;
		}

		await update(ref(firebase, playlistId), playlistUpdates);
	}

	return "PlaylistInfo was sent to database.";
}

// Reads only the timestamps of a playlist instead of the whole thing, which is a fraction of the data
async function readPlaylistTimestamps(playlistId) {
	const [lastUpdatedDBAt, lastVideosChangedAt, lastVideoPublishedAt] = await Promise.all([
		readDataOnce(playlistId + "/lastUpdatedDBAt"),
		readDataOnce(playlistId + "/lastVideosChangedAt"),
		readDataOnce(playlistId + "/lastVideoPublishedAt")
	]);

	return { lastUpdatedDBAt, lastVideosChangedAt, lastVideoPublishedAt };
}

async function readDataOnce(key) {
	console.log(`Reading data for key ${key} from database...`);

	const res = get(child(ref(getDatabase()), key)).then((snapshot) => {
		return snapshot.val();
	});

	return res;
}

// ---------- Helpers ----------
async function getAPIKey(forceGetAllDefaultKeys, useAPIKeyAtIndex = null) {
	// List of API keys that are stored in the database/locally
	let availableAPIKeys;

	// If the user has opted to use a custom API key, use that instead of the default one
	if (!forceGetAllDefaultKeys && configSync.useCustomApiKeyOption && configSync.customYoutubeApiKey) {
		return {
			APIKey: configSync.customYoutubeApiKey,
			isCustomKey: true,
			keyIndex: null
		};
	} else {
		availableAPIKeys = await getFromLocalStorage("youtubeAPIKeys");
	}

	// If there are no API keys saved in local storage or if we need to perform a periodic check, get them from the database.
	if (!availableAPIKeys || configSync.nextAPIKeysCheckTime < Date.now()) {
		let keysFromDatabase;
		let databaseWasReachable = true;
		try {
			keysFromDatabase = await readDataOnce("youtubeAPIKeys");
		} catch (error) {
			databaseWasReachable = false;
			console.log(`Could not fetch the API keys from the database: ${error?.message ?? error}`, true);
		}

		if (databaseWasReachable) {
			// The keys were removed from the database, so we must not keep using the ones we have saved
			if (!keysFromDatabase) {
				return { APIKey: null, isCustomKey: false, keyIndex: null };
			}

			// The API keys get scrambled and stored locally
			availableAPIKeys = keysFromDatabase.map(key => rot13(key, true));
			setInLocalStorage("youtubeAPIKeys", availableAPIKeys);

			console.log("API keys were fetched. Next check will be in one week.");
			// Set the next time to check for API keys to one week from now
			// This only happens after a successful check, so an unreachable database is retried on the next shuffle
			await setSyncStorageValue("nextAPIKeysCheckTime", new Date(new Date().setHours(168, 0, 0, 0)).getTime());
		}

		// If the database could not be reached, we keep using the keys we already have
		if (!availableAPIKeys) {
			return { APIKey: null, isCustomKey: false, keyIndex: null };
		}
	}

	if (forceGetAllDefaultKeys) {
		// Return a list of all API keys
		return { APIKey: availableAPIKeys.map(key => rot13(key, false)), isCustomKey: false, keyIndex: null };
	}

	let usedIndex;
	let chosenAPIKey;
	if (useAPIKeyAtIndex === null) {
		// Choose a random one of the available API keys to evenly distribute the quotas
		usedIndex = Math.floor(Math.random() * availableAPIKeys.length);
		chosenAPIKey = availableAPIKeys[usedIndex];
	} else {
		// Use the API key at the specified index, using the first one if the index is out of bounds
		// This variable is set when a previously chosen key already exceeded its quota
		usedIndex = availableAPIKeys[useAPIKeyAtIndex] ? useAPIKeyAtIndex : 0;
		chosenAPIKey = availableAPIKeys[usedIndex];
	}

	// Return the API key, whether or not it is a custom one, and the index of the API key that was used
	return {
		APIKey: rot13(chosenAPIKey, false),
		isCustomKey: false,
		keyIndex: usedIndex
	};
}

// Very simple cipher to scramble a string
function rot13(message, encrypt) {
	const originalAlpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	const cipher = "nopqrstuvwxyzabcdefghijklmNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLM";
	// do a replace based off of indices
	if (encrypt) {
		return message.replace(/[a-z0-9]/gi, letter => cipher[originalAlpha.indexOf(letter)]);
	} else {
		return message.replace(/[a-z0-9]/gi, letter => originalAlpha[cipher.indexOf(letter)]);
	}
}

// Get all tabs whose url is a YouTube page. Content scripts cannot access the chrome.tabs API
// We are allowed to query tabs for which we have host permissions even without the tabs permission
async function getAllYouTubeTabs() {
	return await chrome.tabs.query({ url: "*://*.youtube.com/*" });
}

async function getCurrentTabId() {
	return await chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
		return tabs[0].id;
	});
}

// If we want to open the video in a tab other than the focused one, we need to use the chrome.tabs API, which is not available in content scripts
async function openVideoInTabWithId(tabId, videoUrl) {
	await chrome.tabs.update(tabId, { active: true, url: videoUrl });
	return true;
}

// ---------- Local storage ----------
async function getFromLocalStorage(key) {
	return await chrome.storage.local.get([key]).then((result) => {
		if (result[key] !== undefined) {
			return result[key];
		}
		return null;
	});
}

async function setInLocalStorage(key, value) {
	await chrome.storage.local.set({ [key]: value });
	return value;
}