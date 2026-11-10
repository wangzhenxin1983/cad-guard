# -*- coding: utf-8 -*-
# 手工构造 Shell Link (.lnk) — MS-SHLLINK 格式，无 COM 依赖
import struct, os

DESKTOP = r"C:\Users\53667\Desktop\CAD编辑器.lnk"
TARGET  = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
ARGS    = "--app=file:///C:/Users/53667/WorkBuddy/工作/CAD编辑器.html"
WORKDIR = r"C:\Users\53667\WorkBuddy\工作\CAD浏览工具"
ICON    = r"C:\Users\53667\.workbuddy\binaries\node\workspace\dwg_pkg\cad_editor.ico,0"

# ---- LinkInfo (LocalBasePath, ANSI) ----
def build_linkinfo(local_base_path):
    vol = struct.pack('<III', 3, 0, 0x0C) + b'\x00'          # DriveType=FIXED, serial, label offset, ""
    lbp = local_base_path.encode('mbcs') + b'\x00'
    suffix = b'\x00'
    vol_off  = 0x1C
    lbp_off  = vol_off + len(vol)
    suf_off  = lbp_off + len(lbp)
    total    = suf_off + len(suffix)
    li  = struct.pack('<IIIII', total, 0x1C, 0x01, vol_off, lbp_off)  # flags: VolumeID|LocalBasePath
    li += struct.pack('<II', 0, suf_off)                     # NetLinkOffset=0, SuffixOffset
    li += vol + lbp + suffix
    assert len(li) == total, (len(li), total)
    return li

def ustr(s):
    b = s.encode('utf-16-le')
    return struct.pack('<H', len(s)) + b                      # UINT16 字符数 + UTF16 数据

# ---- StringData: WorkingDir | CommandLineArguments | IconLocation ----
strings = ustr(WORKDIR) + ustr(ARGS) + ustr(ICON)

LINK_FLAGS = 0x02 | 0x10 | 0x20 | 0x40 | 0x80   # LinkInfo|WorkingDir|CmdArgs|IconLocation|IsUnicode

hdr  = struct.pack('<I', 0x4C)                                   # HeaderSize
hdr += struct.pack('<16s', bytes.fromhex('0114020000000000C000000000000046'))  # {00021401-0000-0000-C000-000000000046}
hdr += struct.pack('<I', LINK_FLAGS)
hdr += struct.pack('<I', 0x80)                                   # FILE_ATTRIBUTE_NORMAL
hdr += b'\x00' * 24                                              # 三个 FILETIME
hdr += struct.pack('<I', 0)                                      # FileSize
hdr += struct.pack('<i', 0)                                      # IconIndex
hdr += struct.pack('<I', 1)                                      # ShowCommand SW_SHOWNORMAL
hdr += struct.pack('<H', 0)                                      # HotKey
hdr += struct.pack('<HII', 0, 0, 0)                              # Reserved
assert len(hdr) == 0x4C, len(hdr)

data = hdr + build_linkinfo(TARGET) + strings + b'\x00\x00\x00\x00'  # 尾部 terminal 4 字节
with open(DESKTOP, 'wb') as f:
    f.write(data)
print("LNK written:", DESKTOP, os.path.getsize(DESKTOP), "bytes")
