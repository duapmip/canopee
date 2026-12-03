import json
from pathlib import Path

# Reviewed wall/camera pairs with traffic, people or equipment in front of the masonry.
review = json.loads(Path(__file__).with_name("facade-review.json").read_text())
OCCLUDED_VIEWS = {tuple(key) for key in review["views"]}
OCCLUDED_BANDS = {tuple(key) for key in review["bands"]}

REPLACEMENTS = review["replacements"]
REPLACED_WALLS = {item["face"]["wall"] for item in REPLACEMENTS}
