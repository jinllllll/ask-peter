# Adding timeline photos

1. Put the image in `images/timeline/`, for example `images/timeline/berkeley.jpg`. Keep it under about 300 KB; 1200×900 (4:3) or wider works well.
2. In `data/timeline.json`, find the milestone and set `"photo": "images/timeline/berkeley.jpg"`, `"alt"` to a short description of what's in the picture, and optionally `"caption"`.
3. Milestones with `"photo": null` show no photo. Paths must start with `images/`. Other values are ignored.
4. **Strip metadata first.** Phone photos usually carry GPS coordinates, the capture time and device details: run `exiftool -all= -overwrite_original images/timeline/<file>` (or `magick mogrify -strip`). Git history is permanent, so a photo pushed with location data stays in the history even after you replace it.
5. **People and surroundings.** Only use photos of other people with their permission (or crop or blur them), and don't name them in the alt text without their OK. Avoid work badges, screens, whiteboards, house numbers, license plates and race bibs.
