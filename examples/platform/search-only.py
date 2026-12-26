"""Synthetic older client. Only a search preview exists. No version, relationships or evidence API."""
import json
import sys

q = json.load(sys.stdin.buffer)
answer = dict(providerV=1, requestId=q["requestId"], target=q["target"], op=q["op"])
if q["target"] != "office":
    answer.update(status="denied")
elif q["providerV"] != 1 or q["op"] != "search":
    answer.update(status="unsupported")
elif q["snapshot"] is not None:
    answer.update(status="version_mismatch")
else:
    rows = []
    if "自助柜" in q["question"]:
        rows.append(dict(object="delivery", content="自助柜生成电子交付记录。", evidence=[]))
    answer.update(status="partial", snapshot=None, items=rows, gaps=["旧入口仅提供预览，无法回读原文。"])
sys.stdout.buffer.write(json.dumps(answer, ensure_ascii=False).encode("utf8"))
