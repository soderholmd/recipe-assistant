# Recipe Assistant

A local, single-user kitchen dashboard that works backwards from one or more serving times. No packages need installing. Node.js 20.12 or later is required.

## Azure OpenAI setup

1. In Azure, create or use an existing Azure OpenAI resource and deploy a chat model. Copy the resource **Endpoint** and a **Key** from the Azure portal's resource page, and note the model's **deployment name** (not just the model name).
2. In this folder, copy `.env.example` to `.env`:

   ```sh
   cp .env.example .env
   ```

   On Windows PowerShell, use `Copy-Item .env.example .env`.
3. Edit `.env` locally and replace the placeholders:

   ```dotenv
   AZURE_OPENAI_ENDPOINT=https://YOUR-RESOURCE.openai.azure.com
   AZURE_OPENAI_DEPLOYMENT=YOUR-DEPLOYMENT-NAME
   AZURE_OPENAI_API_KEY=YOUR-API-KEY
   ```

   The endpoint must be the HTTPS resource origin, without a path. Keep `.env` private: it is excluded from Git, but anyone with access to the file can read its key. Never commit or share it. Environment variables already set in the shell take precedence over `.env`; restart the server after changing either.

## Start

Run `npm start` from this folder and open <http://localhost:3210>. Leave the terminal running. To stop the app, press Ctrl+C in that terminal. The server listens only on `127.0.0.1`; this is a local, single-user app and is not designed for public hosting.

The deployment must support Azure OpenAI chat completions and JSON mode. Reading photos also requires image input (vision) support on that deployment. No Azure resource or Microsoft account is created by the app. Manual recipes and timers work without Azure configuration.

## Using the app

Select **Edit** beside the serving summary to set the main serving date and time and add other named servings, such as snacks or dessert. Changes save as you make them; select **Done** to return to the dashboard. Select **Add a recipe**, choose its serving, then paste a recipe URL or text and select **Interpret recipe**, or add a recipe manually. Use **Edit** on a dish to change its serving or steps. Recipes saved with the previous single-serving version automatically move to the Main serving, retaining their original time, checks and timers. Reassign a serving's dishes before deleting it. Review the title, phases, steps, timing, temperatures, and the model's notes. Existing recipes have all steps in the cook phase until you change them.

To read a photo, choose a JPEG, PNG or WebP file up to 5 MiB and select **Read photo**. The image is sent to the configured Azure OpenAI deployment for transcription; check and correct the text, especially quantities and times, then select **Interpret recipe**. Read additional photos one at a time to append more pages. The transcribed text is retained as the recipe source; the image itself is not saved. Photo reading and interpretation are separate model requests. If the deployment does not accept images, use an image-capable deployment or paste text instead.

Beside each target serving time, **Expected** shows the latest estimated finish among its unfinished dishes and refreshes as the plan changes and time passes. If all dishes are checked off, it says **Ready**; if a remaining dish has no scheduled finish, it says **Unknown · unscheduled steps**. Overdue actions are estimated as starting now rather than silently changing the schedule.

Model notes are collapsed under **Notes** at the bottom of each dish, and in its editor. They are retained for review without occupying space on the dashboard.

New interpretations retain the original recipe link or pasted text, available on the dish tile. For recipes saved before this feature, use **Edit** to add the original link or text.

Step timings take precedence; source totals are rough guides. For new interpretations, the model is asked to flag material ambiguities or major discrepancies, not small timing differences. Its **Check recipe** warning appears in the editor after import and stays until dismissed, even if you edit the recipe. For pages with a structured total time, the same indicator also appears when estimated cook steps exceed that total by more than both 10 minutes and 20%; the comparison updates as steps change. These checks do not correct the recipe or catch every issue, and model warnings can be wrong. Existing recipes must be imported again to receive model warnings under the updated prompt.

Each dish separates **prep**, an unscheduled advance checklist, from **cook**, scheduled backwards from serving. Prep has no deadlines or automatic alerts; its durations are estimates and you can start a timer manually. Finish prep and any required waiting before the cook phase starts. The app does not enforce that dependency. Prep steps must precede cook steps; change phase starting at their boundary. In the editor, add prep or cook steps with the corresponding buttons.

Prep and cook sections collapse automatically when every action in that section is checked. Select a section heading to expand or collapse it; your choice is saved. Unchecking a completed action or adding a step reopens the section.

The interpreter groups actions done together, but its results still need review. In **Edit**, use **Merge with next** to combine consecutive actions that don't need separate reminders. Their durations are added, and the merged action is complete only if both were complete. Merge only actions performed together, not across a wait that needs another intervention. Prep and cook actions, or actions with different oven temperatures, cannot be merged. If one action has an oven temperature and the other does not, the oven-conflict check treats the entire merged duration as oven time, which can overstate occupancy. Existing running timers are not changed.

Long instructions are displayed as sentence bullets in the dashboard, timers and reminders. This is presentation only: the original wording, action grouping and timer schedule do not change.

For cook steps, the duration is the elapsed minutes from that action **until the next cook action**, or until the dish is ready for the final step. Recheck durations when moving steps between phases. Set zero for an instantaneous action. Cook steps run sequentially; if parts overlap, adjust them or add them as separate dishes. Set **Ready ... min before serving** for anything that should finish earlier. Dates before serving day appear automatically.

Enter an **oven °C** value for every timed cook step that occupies the oven, including each period when a dish stays in the oven across intermediate actions. Leave it blank for non-oven steps. When overlapping steps need different entered temperatures, the app shows an **Oven conflict** indicator on each affected dish, assuming one oven. Hover over or keyboard-focus this indicator or **Check recipe** to see details. Oven checks compare exact Celsius values and do not account for fan settings, capacity, preheating unless represented as a timed step, or time needed to change temperature. Unscheduled prep and steps without a temperature cannot be checked. Previously saved recipes need temperatures entered in the editor; new AI interpretations suggest temperatures for review.

Each dish tile shows its estimated finish, next action, difference from its planned finish, and status. Status reflects recorded starts and checked-off steps: prep is **Prepping**, cook is **Cooking**, and all checked steps are **Completed**. Starting a prep timer records its start for status; use **Clear start** in the detailed prep list to undo it without stopping the timer. Prep has no scheduled finish. If an unstarted cook action is overdue, the finish estimate assumes it starts now; if the final started action runs past its estimated end, the displayed time is a lower bound. Neither estimate changes the stored schedule. Completed dishes show no finish estimate because actual completion time is not recorded. Open **Steps & recipe** for the full checklists, recipe source and planned/actual start controls; open **All cook actions in time order** for the combined timeline.

Use **Set start** to record or correct the dish start without starting a timer. Starting any cook action's timer records its actual start; the reminder also lets you enter a different actual time. When an action starts early or late, unstarted actions after it and the estimated ready time shift accordingly; other dishes keep their own schedules. Use **Edit start** beside a started action to correct or clear its time. Already recorded starts and checked-off actions retain their times. Oven conflicts and reminders use the recorded schedule, not the overdue estimate.

The bars show how much of each estimated action period has elapsed; an instantaneous action has no bar. Checking an action off without recording its start does not move subsequent actions. Start a timer manually when you begin an action, using its **Start timer** or **Timer** button; assignment and scheduled start times do not start timers automatically. An instant action can be marked started without a timer. A timer started from a reminder with an explicitly backdated start counts from that time. Timers already running are not changed when the schedule is edited.

When a cook action is due, a pop-up lets you start its timer, delay the reminder by five minutes or a custom number of minutes, or cancel the reminder. Delaying only postpones the reminder; the schedule shifts when you record the actual start, not when you snooze. Cancelling dismisses the reminder without marking the action complete. Instant actions have no timer. Simultaneous reminders appear one at a time; a reminder waits if another dialog is open. Snoozed and unanswered reminders survive a reload, but scheduled actions that became due while the app was closed are not replayed.

Recipe timers show **Timer finished** when they expire; the action is not complete until you select **Done** or check it off. Completing an action removes its linked recipe timers and offers the next action without shifting its schedule until you start it. If any linked timer is still running, choose **Wait for timer** to complete the action when all its current timers finish, or **Move on now** to complete it immediately. Waiting survives a reload and holds later reminders for that dish. Removing the waiting timer cancels the wait. Manual timers remain independent. An older timer that only matches an action by name requires your confirmation before linking; an ambiguous or unmatched timer must be removed manually.

Click **Enable alerts** and grant browser permission for notifications. Keep the page open and the computer awake: closed tabs, browser sleep, operating-system notification settings, and audio restrictions can prevent or delay alerts. Test alerts before relying on them. Timers use absolute deadlines and survive a page reload in the same browser. A wait that ends while the page is closed is processed when it is reopened.

Recipes, completion states, serving time and timers are stored in that browser's local storage, not a server database. Clearing browser data deletes the plan. Use one browser tab to edit a plan at a time. Recipe text and fetched page content are sent to the configured Azure OpenAI resource; linked recipe sites are contacted by the local server. Some sites block automated access, in which case paste the recipe text instead. API keys stay in the local `.env` file or server environment, not in the browser or saved plan.

Run the local checks with `npm test`.
