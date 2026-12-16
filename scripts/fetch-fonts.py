import re, urllib.request, os
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
url = "https://fonts.googleapis.com/css2?family=Russo+One&family=Rubik:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&display=swap"
req = urllib.request.Request(url, headers={"User-Agent": UA})
css = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
blocks = re.findall(r"/\*\s*([^*]+?)\s*\*/\s*@font-face\s*\{([^}]+)\}", css)
out = []
os.makedirs("public/fonts", exist_ok=True)
seen = {}
for subset, body in blocks:
    fam = re.search(r"font-family:\s*'([^']+)'", body).group(1)
    style = re.search(r"font-style:\s*(\w+)", body).group(1)
    weight = re.search(r"font-weight:\s*(\d+)", body).group(1)
    ur = re.search(r"unicode-range:\s*([^;]+);", body)
    ur = ur.group(1).strip() if ur else ""
    src = re.search(r"url\((https://[^)]+)\)", body).group(1)
    if subset not in ("cyrillic", "latin"):
        continue
    key = (fam, weight, subset)
    if key in seen:
        continue
    fname = "%s-%s-%s.woff2" % (fam.lower().replace(" ", "-"), weight, subset)
    data = urllib.request.urlopen(urllib.request.Request(src, headers={"User-Agent": UA}), timeout=30).read()
    open(os.path.join("public/fonts", fname), "wb").write(data)
    seen[key] = True
    out.append("@font-face{font-family:'%s';font-style:%s;font-weight:%s;font-display:swap;src:url('/fonts/%s') format('woff2');unicode-range:%s;}" % (fam, style, weight, fname, ur))
open("public/css/fonts.css", "w", encoding="utf-8").write("\n".join(out) + "\n")
print("fonts downloaded:", len(seen), "files")
for f in sorted(os.listdir("public/fonts")): print(" ", f, os.path.getsize("public/fonts/"+f))
