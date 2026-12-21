# ThinkLens for Zotero · PDF translation and bilingual reading

Read English papers alongside a Chinese translation in the Zotero PDF reader. Translate a page while keeping figures and equations in view, or select a passage for a translation or AI explanation. Send a paper to ThinkLens Web and bring knowledge cards and annotations back as Zotero child notes.

[Download the latest XPI](https://github.com/yangkaiHandsome/zotero_thinklens/releases/latest/download/zotero-thinklens.xpi) · [Installation and checksum (Chinese)](https://www.thinklens.cn/zotero) · [Zotero Chinese Community store](https://zotero-chinese.com/plugins/yangkaiHandsome/zotero_thinklens)

[中文版](README.md) · [Privacy details in Chinese](PRIVACY.md) · [Changelog](CHANGELOG.md)

![ThinkLens for Zotero](docs/images/reader.png)

Zotero 10.0.11 with a sample paper and a scripted translation from a local test service.

## Installation

[Download the latest XPI](https://github.com/yangkaiHandsome/zotero_thinklens/releases/latest/download/zotero-thinklens.xpi) or choose a version from [Releases](https://github.com/yangkaiHandsome/zotero_thinklens/releases). Drag the XPI into **Tools → Plugins** in Zotero. Try three page translations without signing in. Both modes share the allowance across papers. Successful retranslations count, but viewing a cached page is free. Trial results stay in memory for the current session. To continue, open **Settings → ThinkLens** to authorize a device in your browser or enter a personal access token.

The manifest accepts Zotero 7.0 through 10.0.x. Consult the release notes for tested versions. Some controls are currently in Chinese.

## Reading and privacy

- Open a PDF and use the ThinkLens panel. Layout mode sends a single extracted PDF page. Text mode sends that page’s text and can be used as a fallback. Selected-text actions send the selection and any available context. Translation requests include a file fingerprint.
- Right-click a paper to send it to ThinkLens Web for in-depth reading. This can upload the entire PDF, bibliographic metadata and collection paths. Pulling notes into a shared library may make them visible to group members.
- Translation results are cached locally. Clear the cache and disconnect in settings. Removing the plugin does not remove cloud projects or imported notes.
- Beyond the three-page trial, online features require a [ThinkLens account](https://thinklens.cn) and are subject to plan limits and possible charges. Check the service’s privacy terms before submitting sensitive material.

## Development

With Node.js 22, npm, zip and unzip installed, run `npm ci` followed by `npm run verify`. Find the verified XPI and update manifest in `dist/`. The [MIT license](LICENSE) covers the client. Third-party notices ship in the XPI.

For private reports use the contact form on the [ThinkLens website](https://www.thinklens.cn). Keep credentials and unpublished papers out of public issues.
