"""Package the normal synth with the public asset base and limited features."""
import sys
from pathlib import Path
from shutil import copyfile

site = Path(sys.argv[1])
manifest = Path(__file__).with_name("free-assets.txt")
for asset in manifest.read_text().splitlines():
    src = site / asset
    dest = site / "try" / asset
    dest.parent.mkdir(parents=True, exist_ok=True)
    if asset == "index.html":
        html = src.read_text()
        charset = '<meta charset="utf-8">'
        if html.count(charset) != 1:
            raise ValueError("Cannot locate the synth document head")
        rack = '<script src="./channel-rack.js"></script>'
        if html.count(rack) != 1:
            raise ValueError("Cannot locate the channel rack script")
        # The public entry uses a fixed CloudFront asset allowlist.
        html = html.replace(rack, "<script>" + (site / "channel-rack.js").read_text() + "</script>")
        dest.write_text(html.replace(charset, charset + '\n<base href="/try/" data-free-synth>'))
    else:
        copyfile(src, dest)
