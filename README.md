# LeetCode Friends Contest Tracker Extension

A Chrome extension that enhances the LeetCode contest ranking page by allowing you to follow your friends and view their contest performance alongside the global rankings.

## Features

* ⭐ **Add Friends**: Click the star icon next to the username of the user's LeetCode profile page.
* 📊 **Friends Tab**: A dedicated "Friends" button on the contest ranking page to toggle and display only your followed friends' performance. Works with both LeetCode ranking layouts (see [Supported ranking layouts](#supported-ranking-layouts)).
* 💬 **Status Dialogs**: Clicking **Friends** never spins forever. Depending on the situation you get: a *fetching* spinner (while standings load), *No friends added yet*, *No friends in this contest*, or *Couldn't fetch standings* (with a hint to reload).
* ⚡ **Fast Data Fetch**: Concurrently retrieves up to 12,500 rankings (first 500 pages) in \~100 seconds using batched asynchronous requests.
* 💾 **Local Storage**: Caches contest rankings and friend lists in Chrome's local storage for instant reloads.
* 🌐 **Country Flags**: Displays country emojis next to your friends' usernames for easy identification.
* ⏱️ **Detailed Metrics**: Shows username, rank, total score, finish time (with penalties), and per-problem submission times.
* 📢 **Popup Dashboard**: A browser action (popup) listing all your saved friends with their current contest rating and last submission date, linking directly to their LeetCode profiles.

## UI Preview

| Fetching Modal                                      | Friends Tab                                      | Popup Dashboard                     |
| --------------------------------------------------- | ------------------------------------------------ | ----------------------------------- |
| ![Fetching Results](ui-images/fetching_results.png) | ![Friends Rankings](ui-images/friends_ranks.png) | ![Popup](ui-images/popup_image.png) |

## Installation

### 1. **From the Chrome Web Store**

Install the latest release directly:  
[LeetCode Friends Rank Checker – Chrome Web Store](https://chromewebstore.google.com/detail/LeetCode%20Friends%20Rank%20Checker/aajplhnjobdefcjgghdpanciaiioihhm)

- Click **Add to Chrome**.  
- Confirm by clicking **Add extension** in the popup.  
- Pin the extension to your toolbar for easy access.

---

### 2. **(Optional) From Source**

If you want to run a development build locally:

```bash
git clone https://github.com/JaishreeramCoder/leetcode-friends-contest-tracker.git
```

- Open Chrome and go to `chrome://extensions`.
- Enable **Developer mode** (top-right).
- Click **Load unpacked** and select the `leetcode-friends-extension` folder.
- Pin the extension to your toolbar.

## Usage

1. **Add a friend**:

   * Go to any LeetCode user's profile page (e.g., `https://leetcode.com/u/non_deterministic/`).
   * Click the ⭐ icon next to a username to follow.
2. **View friends in contest**:

   * Go to any LeetCode contest ranking page (e.g., `https://leetcode.com/contest/biweekly-contest-156/ranking/1/?region=global_v2`) and find the **Friends** button:
     * **Newer contests** – a small **Global | Friends** switch appears on the left of the participants / AK counters.
     * **Older contests** – the **Friends** tab appears between the **Global** and **LLM** tabs.
   * Click **Friends**:

     * If data is already cached, it filters and displays only your followed users.
     * If not, a modal appears asking you to wait while it fetches results.
3. **Browser popup**:

   * Click the extension icon to open the popup.
   * See your saved friends along with:

     * Username (clickable link to profile)
     * User slug
     * Current contest rating
     * Date of last submission

## Architecture & Implementation

### 1. Data Extraction

* **Global Rankings API**: Leverages `https://leetcode.com/contest/api/ranking/{contestKey}/?pagination={page}&region=global_v2` to fetch 25 users per page without authentication.
* **Concurrency**: Uses a `poolLimit` (default 6) and `batchSize` (default 250), with a `BATCH_DELAY_MS` gap (default 6000ms) between batches, to fetch 500 pages in parallel batches.
* **Retry Logic**: On fetch failure, retries the same page after 1 second to ensure complete results.

### 2. Content Script (content.js)

* **Friend Star Injection**:

  * Uses a custom `waitForXPath()` helper to locate LeetCode's dynamically rendered span elements (text = "Rank").
  * Injects a star icon element; on click, stores friend data (`username`, `user_slug`) in Chrome local storage.
* **Rendering Friends Tab**:

  * Listens for URLs matching `/contest/api/ranking/{contestKey}/...`.
  * Reads cached rankings and friend list from local storage.
  * Converts UNIX timestamps to IST finish times and calculates `hh:mm:ss` durations.
  * Maps country names (e.g., "United States") to flag emojis via a predefined lookup.
  * Builds a table mirroring LeetCode's style (alternating row colors) and appends under the Friends tab.
* **Status Dialogs** (`getFriendsStatus()` / `showFriendsStatusDialog()`):

  * `loading` – a crawl for the current friends is pending/running (spinner). A crawl is started right away if none is running.
  * `no-friends` – the friends list is empty.
  * `none-participated` – every current friend was crawled (`crawledSlugs`) and none appeared in the top 12,500.
  * `error` – the last crawl failed and none is running.
  * The dialog re-evaluates automatically when storage changes and closes itself once a table can be shown.
* **Auto-refresh**: each open ranking tab re-crawls every 5 minutes (`CRAWL_INTERVAL_MS`). While the Friends table is on screen it redraws by itself when fresh data lands. Adding a friend mid-contest (even from a profile in another tab) starts a crawl immediately and the new friend shows up when it finishes.
* **Strict gating**: `RANKING_PATH_RE` in `content.js` restricts all ranking logic to `/contest/weekly-contest-N/ranking/` and `/contest/biweekly-contest-N/ranking/`; everything else is left untouched.
* **Tab Toggle Logic**:

  * Hides Global and LLM sections when Friends is active, updating `data-state`, `aria-state`, and `tabIndex` for proper keyboard accessibility (legacy layout) or `data-state` / `aria-pressed` (new switch).
  * Re-mounts itself if LeetCode's React re-renders the header, and resets to Global when you hop to another contest without a page reload.

### Supported ranking layouts

LeetCode removed the LLM section from the ranking page of newer contests, which also removed the `Global | LLM` tab group the extension used to hook into. `content.js` therefore detects the layout at runtime (`detectLayout()`):

| Layout | How it is detected | What the extension does |
| --- | --- | --- |
| **Legacy** (older contests) | A `Global` tab button / `role="tablist"` next to the stats block | Injects a **Friends** tab before **LLM** (original behaviour) |
| **Modern** (newer contests) | Stats block (users icon + `AK!` counter) present, **no** tab group | Mounts its own **Global \| Friends** switch left of the stats block |
| **Fallback** | Neither anchor found within ~3s | Mounts the switch just above the ranking table |

The Friends table itself (`showFriendsView`) only relies on the `Rank` / `Name` header cells and is shared by all layouts. If LeetCode changes its markup again, only the small anchor finders at the top of the "LAYOUT DETECTION" section in `content.js` should need touching.

### 3. Background Script & Proxies

* (Future) Implementation may include advanced rate-limit handling via exponential backoff and proxy rotation in `background.js`.

### 4. Popup (popup.html, popup.js, popup.css)

* **No Friends**: Displays a placeholder message if no saved friends.
* **Friend List**:

  * Dynamically fetches each friend's current rating and last submission date using LeetCode's GraphQL endpoint (`https://leetcode.com/graphql`).
  * Renders a clickable list; selecting a friend opens their LeetCode profile.
* **Styling**: Clean, minimal CSS in `popup.css` with responsive layout.

## Configuration

Adjust the following constants in `content.js` to tune performance:

```js
const POOL_LIMIT = 6;
const BATCH_SIZE = 250;
const BATCH_DELAY_MS = 6000;
const MAX_PAGES = 500; // fetches up to 12,500 users
```

## Resources

* 📹 **Demo Video**: [Watch on YouTube](https://youtu.be/wUPa8KRKiaY?si=Jw9PafIj-Qd4HQZD)
* 📄 **Development Flow Document**: [Read the flow details](https://docs.google.com/document/d/1JiM4skOP-ovE9L6edUGRO_fWKWqp2wixcn3hw18gxWU/edit?tab=t.0)

## Contributing

Contributions are welcome! Feel free to submit issues or pull requests for bug fixes, feature suggestions, or performance improvements.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
