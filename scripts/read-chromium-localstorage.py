#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""读取 Chromium 内核浏览器（Chrome/Edge）的 localStorage LevelDB。

用途：离线分析浏览器存储机制。仅可在你自己拥有、有权访问的浏览器配置目录上使用。

用法：
    python scripts/read-chromium-localstorage.py "<leveldb 目录>"
    python scripts/read-chromium-localstorage.py "<leveldb 目录>" --origin web.yinchaoyongxian.com
    python scripts/read-chromium-localstorage.py "<leveldb 目录>" --json out.json

依赖：仅标准库（自带 Snappy 解码器）。
"""
import argparse
import json
import os
import struct
import sys

# Windows 控制台默认 GBK，避免输出中文/替换字符时报错
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ENC_UTF16 = 0x00
ENC_UTF8 = 0x01


# ------------------------------------------------------------------ Snappy

def snappy_decompress(data):
    """Snappy 块解码（LevelDB 块压缩格式）。"""
    pos = 0
    uncompressed_len = 0
    shift = 0
    while True:
        b = data[pos]
        pos += 1
        uncompressed_len |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7

    out = bytearray()
    while pos < len(data):
        tag = data[pos]
        pos += 1
        t = tag & 0x03
        if t == 0:                       # literal
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                nbytes = ln - 59
                ln = 0
                for i in range(nbytes):
                    ln |= data[pos] << (8 * i)
                    pos += 1
                ln += 1
            out += data[pos:pos + ln]
            pos += ln
        else:                            # copy
            if t == 1:
                ln = ((tag >> 2) & 0x07) + 4
                offset = ((tag >> 5) << 8) | data[pos]
                pos += 1
            elif t == 2:
                ln = (tag >> 2) + 1
                offset = data[pos] | (data[pos + 1] << 8)
                pos += 2
            else:
                ln = (tag >> 2) + 1
                offset = (data[pos] | (data[pos + 1] << 8) |
                          (data[pos + 2] << 16) | (data[pos + 3] << 24))
                pos += 4
            start = len(out) - offset
            for i in range(ln):
                out.append(out[start + i])
    return bytes(out)


# ------------------------------------------------------------------ LevelDB

def read_varint(buf, pos):
    result = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return result, pos


def parse_block(data):
    """解析 data block（含前缀压缩的 key）。返回 [(key, value), ...]。"""
    if len(data) < 4:
        return []
    num_restarts = struct.unpack('<I', data[-4:])[0]
    restart_arr_start = len(data) - 4 - 4 * num_restarts
    if restart_arr_start < 0:
        return []
    entries = []
    last_key = b''
    pos = 0
    while pos < restart_arr_start:
        shared, pos = read_varint(data, pos)
        non_shared, pos = read_varint(data, pos)
        value_len, pos = read_varint(data, pos)
        key_delta = data[pos:pos + non_shared]
        pos += non_shared
        value = data[pos:pos + value_len]
        pos += value_len
        key = last_key[:shared] + key_delta
        last_key = key
        entries.append((key, value))
    return entries


def read_table(path):
    with open(path, 'rb') as f:
        buf = f.read()
    if len(buf) < 48:
        return []
    footer = buf[-48:]
    if footer[40:48] != b'\x57\xfb\x80\x8b\x24\x75\x47\xdb':
        return []
    pos = 0
    _, pos = read_varint(footer, pos)
    _, pos = read_varint(footer, pos)
    index_off, pos = read_varint(footer, pos)
    index_size, pos = read_varint(footer, pos)

    def load_block(off, size):
        raw = buf[off:off + size + 5]
        if len(raw) < size + 5:
            return None
        block, btype = raw[:size], raw[size]
        if btype == 1:
            return snappy_decompress(block)
        return block

    index_block = load_block(index_off, index_size)
    if index_block is None:
        return []
    out = []
    for _k, v in parse_block(index_block):
        p = 0
        off, p = read_varint(v, p)
        size, p = read_varint(v, p)
        db = load_block(off, size)
        if db:
            out.extend(parse_block(db))
    return out


def read_wal(path):
    """读取 .log（预写日志）中的记录，尽力解析 key/value。"""
    with open(path, 'rb') as f:
        buf = f.read()
    # WAL 记录：32bit crc | 16bit length | 8bit type | payload
    out = []
    pos = 0
    while pos + 7 <= len(buf):
        length = struct.unpack('<H', buf[pos + 4:pos + 6])[0]
        typ = buf[pos + 6]
        payload = buf[pos + 7:pos + 7 + length]
        if typ == 1 and payload:  # FULL
            try:
                out.extend(parse_block(payload))
            except Exception:
                pass
        pos += 7 + length
        # 32KB 分块
        if pos % 32768 == 0 and pos + 7 <= len(buf):
            pass
    return out


def decode_value(raw):
    """按 Chromium localStorage 的 1 字节编码标记解码。"""
    if not raw:
        return ''
    marker, body = raw[0], raw[1:]
    if marker == ENC_UTF16:
        return body.decode('utf-16-le', 'replace')
    if marker == ENC_UTF8:
        return body.decode('utf-8', 'replace')
    return raw.decode('utf-8', 'replace')


def decode_key(raw):
    return raw.decode('utf-8', 'replace')


def collect(leveldb_dir, origin=None):
    entries = {}
    for name in sorted(os.listdir(leveldb_dir)):
        path = os.path.join(leveldb_dir, name)
        if not os.path.isfile(path):
            continue
        pairs = []
        try:
            if name.endswith('.ldb'):
                pairs = read_table(path)
            elif name.endswith('.log'):
                pairs = read_wal(path)
        except Exception:
            continue
        for k, v in pairs:
            ks = decode_key(k)
            if origin and origin not in ks:
                continue
            entries[ks] = decode_value(v)
    return entries


def main():
    ap = argparse.ArgumentParser(description='读取 Chromium localStorage LevelDB')
    ap.add_argument('leveldb_dir')
    ap.add_argument('--origin', help='只显示包含该字符串的 key')
    ap.add_argument('--json', help='导出 JSON 到文件')
    args = ap.parse_args()

    if not os.path.isdir(args.leveldb_dir):
        print('目录不存在: %s' % args.leveldb_dir, file=sys.stderr)
        return 2

    entries = collect(args.leveldb_dir, args.origin)
    if args.json:
        with open(args.json, 'w', encoding='utf-8') as f:
            json.dump(entries, f, ensure_ascii=False, indent=1)
        print('已导出 %d 条到 %s' % (len(entries), args.json))
        return 0

    print('共 %d 条' % len(entries))
    for k, v in entries.items():
        print('KEY: %s' % k)
        print('VAL: %s' % v[:500])
        print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
