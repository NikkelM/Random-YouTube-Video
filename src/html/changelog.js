// Contains logic for the "Changelog" page
import changelogText from "../../CHANGELOG.md" with { type: "text" };
import { getChangelogForVersion } from "../utils.js";
import { buildShufflingHints } from "./htmlUtils.js";

// ----- Setup -----
const domElements = getDomElements();

const { version, version_name } = chrome.runtime.getManifest();
const currentVersion = version_name ?? version;
domElements.updateHeading.innerText = `Random YouTube Video - v${currentVersion}`;

const availableVersions = [...changelogText.matchAll(/^## (v\d+(?:\.\d+)+(?:-\w+)?)[ \t]*\r?$/gm)].map((heading) => heading[1]);
addVersionsToDropdown(availableVersions);

// Change the displayed changelog to the chosen version
domElements.chooseChangelogVersionDropdown.addEventListener("change", function () {
	updateChangelog(this.value);
});

updateChangelog();
await buildShufflingHints(domElements);

function addVersionsToDropdown(versions) {
	// Add all versions to the dropdown menu
	versions.forEach(version => {
		const option = document.createElement("option");
		option.value = version;
		option.innerText = version;
		domElements.chooseChangelogVersionDropdown.appendChild(option);
	});
}

// ---------- DOM ----------
// Get all relevant DOM elements
function getDomElements() {
	return {
		// The document heading with the current version
		updateHeading: document.getElementById("updateHeading"),
		// Text that is shown if there is no changelog for the currently installed version
		noChangelogErrorP: document.getElementById("noChangelogErrorP"),
		// Div that is shown if there are no release notes to display
		genericErrorDiv: document.getElementById("genericErrorDiv"),
		// The div containing all elements below the heading
		belowHeadingDiv: document.getElementById("belowHeadingDiv"),
		// The heading containing the "What's new in <version>:" text
		whatsNewHeader: document.getElementById("whatsNewHeader"),
		// The div containing the changelog, an unordered list element
		changelogDiv: document.getElementById("changelogDiv"),
		// The dropdown menu for selecting a version
		chooseChangelogVersionDropdown: document.getElementById("chooseChangelogVersionDropdown"),
		// The p element containing the shuffle hint
		shufflingHintP: document.getElementById("shufflingHintP"),
		// The button that displays the next shuffle hint
		nextHintButton: document.getElementById("nextHintButton"),
	}
}

// ----- Changelog -----
function updateChangelog(forVersion = `v${currentVersion}`) {
	let thisVersionChangelog = getChangelogForVersion(changelogText, forVersion);
	const hasRequestedVersion = thisVersionChangelog !== "";

	if (!hasRequestedVersion) {
		forVersion = availableVersions[0];
		thisVersionChangelog = getChangelogForVersion(changelogText, forVersion);
	}
	if (!thisVersionChangelog) {
		console.error("No release notes found in the bundled changelog.");
		domElements.genericErrorDiv.classList.remove("hidden");
		return;
	}

	domElements.noChangelogErrorP.classList.toggle("hidden", hasRequestedVersion);
	domElements.whatsNewHeader.innerText = `What's new in ${forVersion}:`;
	domElements.chooseChangelogVersionDropdown.value = forVersion;

	// Add the changelog to the changelogDiv in the form of an unordered list, with each line being a list item, minus the leading "- "
	const changelogList = document.createElement("ul");
	changelogList.classList.add("thirdWidth", "textLeft");
	changelogList.innerHTML = thisVersionChangelog.replace(/^- /gm, "<li>");

	domElements.changelogDiv.replaceChildren(changelogList);

	// Show the changelog if it was hidden
	domElements.belowHeadingDiv.classList.remove("hidden");
}