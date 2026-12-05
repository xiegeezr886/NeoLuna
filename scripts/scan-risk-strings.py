"""Pull risk-control vocabulary out of the official client binary.

NeoLuna classifies offline reasons by matching server text, and classifies
renewal failures by server codes. Both tables were written from observation.
This script asks the binary what it actually knows: which phrases about
verification, risk, freezing and being kicked it carries, and which numeric
codes sit next to them.

    python scripts/scan-risk-strings.py --module <wrapper.node> [--json]
"""
import argparse
import json
from pathlib import Path
import re

# Printable ASCII plus UTF-8 continuation bytes; Chinese client strings are UTF-8.
RUN = re.compile(rb'[\x20-\x7e\xc2-\xf4][\x20-\x7e\x80-\xbf]{3,200}')

KEYWORDS = {
    'verification': ['安全验证', '身份验证', '设备确认', '设备锁', '需要验证', '验证码', '短信验证',
                     'security verification', 'device verification', 'verify'],
    'risk': ['风险', '风控', '异常登录', '异常', '可疑', '疑似', 'risky', 'risk control'],
    'enforcement': ['冻结', '封禁', '封号', '限制登录', '禁止登录', '违规', 'frozen', 'banned', 'restricted'],
    'offline': ['登录已失效', '下线通知', '被踢', '其他设备', '另一台设备', '异地登录', '重新登录',
                'kicked', 'signed out', 'another device'],
}

# QQ server codes in this family show up as 9-digit numbers starting with 1.
CODE = re.compile(rb'(?<![0-9])1[0-9]{8}(?![0-9])')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--module', type=Path, required=True)
    parser.add_argument('--json', action='store_true')
    parser.add_argument('--sample', type=int, default=6)
    args = parser.parse_args()
    blob = args.module.read_bytes()

    found = {k: {} for k in KEYWORDS}
    for match in RUN.finditer(blob):
        try:
            text = match.group().decode('utf-8')
        except UnicodeDecodeError:
            continue
        if not any('\u4e00' <= ch <= '\u9fff' for ch in text) and len(text) < 8:
            continue
        for group, words in KEYWORDS.items():
            for word in words:
                if word in text:
                    found[group].setdefault(word, []).append(text.strip())

    codes = {}
    for match in CODE.finditer(blob):
        code = match.group().decode()
        head = blob[max(0, match.start() - 120):match.start()]
        tail = blob[match.end():match.end() + 120]
        codes[code] = codes.get(code, 0) + 1

    report = {'module': args.module.name, 'size': len(blob),
              'phrases': {group: {word: len(items) for word, items in words.items()}
                          for group, words in found.items()},
              'phrases_missing': {group: [w for w in words if w not in found[group]]
                                  for group, words in KEYWORDS.items()},
              'codes_starting_with_1_9_digits': len(codes),
              'top_codes': sorted(codes.items(), key=lambda kv: -kv[1])[:12]}
    if args.json:
        print(json.dumps(report, indent=2))
        return
    print(f"{report['module']}  {report['size']:,} bytes\n")
    for group in KEYWORDS:
        present = report['phrases'][group]
        print(f"[{group}]")
        for word, count in present.items():
            samples = found[group][word][:args.sample]
            print(f"   {word}  x{count}")
            for s in samples[:2]:
                print(f"      · {s[:90]}")
        missing = report['phrases_missing'][group]
        if missing:
            print(f"   not found: {', '.join(missing)}")
        print()
    print(f"9-digit codes beginning with 1: {len(codes)} distinct")
    for code, count in report['top_codes']:
        print(f"   {code} x{count}")


if __name__ == '__main__':
    main()
