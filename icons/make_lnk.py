# -*- coding: utf-8 -*-
# 使用 Windows Shell COM 创建稳定的 Edge App 快捷方式
import subprocess

DESKTOP = r"C:\Users\53667\Desktop\CAD编辑器.lnk"
TARGET  = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
ARGS    = "--app=file:///C:/Users/53667/WorkBuddy/%E5%B7%A5%E4%BD%9C/CAD%E6%B5%8F%E8%A7%88%E5%B7%A5%E5%85%B7/CAD%E7%BC%96%E8%BE%91%E5%99%A8.html"
WORKDIR = r"C:\Users\53667\WorkBuddy\工作\CAD浏览工具"
ICON    = r"C:\Users\53667\WorkBuddy\工作\CAD浏览工具\icons\cad_editor.ico,0"

def q(s):
    return "'" + s.replace("'", "''") + "'"

ps = f"""
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut({q(DESKTOP)})
$sc.TargetPath = {q(TARGET)}
$sc.Arguments = {q(ARGS)}
$sc.WorkingDirectory = {q(WORKDIR)}
$sc.IconLocation = {q(ICON)}
$sc.Save()
"""
subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], check=True)
print("LNK written:", DESKTOP)
