package main

import (
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	cmdModeVRM       = 1005
	cmdModeLive2D    = 1000
	cmdModeChibi     = 1003
	cmdToggleRoam    = 1004
	cmdOpenVrmDir    = 1006
	cmdOpenVrmaDir   = 1007
	cmdFormMaiden    = 1001
	cmdFormPetite    = 1002
	cmdFrameBust     = 1011
	cmdFrameFull     = 1012
	cmdScale65       = 1020
	cmdScale85       = 1021
	cmdScale100      = 1022
	cmdScale125      = 1023
	cmdScale150      = 1024
	cmdChristmas     = 1031
	cmdPomodoroStart = 1041
	cmdPomodoroStop  = 1042
	cmdToggleFade    = 1050
	cmdToggleLock    = 1051
	cmdToggleGhost   = 1052
	cmdOpenStudio    = 1061
	cmdResetPos      = 1071
	cmdExit          = 1099
	cmdVrmBase       = 2000
	cmdActionHeart   = 3001
	cmdActionWave    = 3002
	cmdActionWink    = 3003
	cmdActionSpin    = 3004
	cmdActionCheer   = 3005
	cmdActionShy     = 3006
	cmdActionStretch    = 3007
	cmdVrmaBase         = 4000
	cmdAgyInstallWs     = 5001
	cmdAgyInstallGlobal = 5002
	cmdAgySimThink      = 5003
	cmdAgySimDone       = 5004
	cmdAgySimError      = 5005
	cmdToggleLan        = 5011
	cmdOpenPair         = 5012
	cmdRotateLanPin     = 5013
	cmdToggleAutoHide   = 5021
	cmdToggleBreak      = 5022
	cmdToggleChime      = 5023
	cmdToggleAutoOutfit = 5024
)

func friendlyVrmaMenuLabel(filename string) string {
	switch strings.ToLower(filename) {
	case "idle_loop.vrma":
		return "回到自然待机 (Idle)"
	case "vrma_02_greeting.vrma":
		return "礼貌鞠躬问候"
	case "vrma_03_peace.vrma":
		return "剪刀手比耶 Wink"
	case "vrma_04_shoot.vrma":
		return "发射心动光波"
	case "vrma_05_spin.vrma":
		return "轻盈转圈展示"
	case "vrma_06_model_pose.vrma":
		return "偶像杂志摆拍"
	case "vrma_01_showcase.vrma":
		return "全身可爱展示"
	case "vrma_07_squat.vrma":
		return "元气热身运动"
	case "daily_clapping.vrma":
		return "开心拍手鼓掌"
	case "daily_blush.vrma":
		return "害羞脸红扭捏"
	case "daily_jump.vrma":
		return "开心原地小跳"
	case "daily_look_around.vrma":
		return "好奇东张西望"
	case "daily_relax.vrma":
		return "慵懒伸展放松"
	case "daily_thinking.vrma":
		return "歪头认真思考"
	case "daily_sleepy.vrma":
		return "困倦眯眼打盹"
	case "daily_goodbye.vrma":
		return "元气挥手打招呼"
	default:
		name := filename
		if idx := strings.LastIndex(name, "."); idx > 0 {
			name = name[:idx]
		}
		return "自定义：" + name
	}
}

func friendlyVrmMenuLabel(filename string) string {
	switch strings.ToLower(filename) {
	case "shiori_01_sailor_twinbun.vrm":
		return "樱粉双丸子·水手服"
	case "shiori_02_magic_academy.vrm":
		return "樱粉双马尾·魔法学院"
	case "shiori_03_alchemy_dress.vrm":
		return "樱粉呆毛·炼金洋装"
	case "shiori_04_sailor_coat.vrm":
		return "樱粉直发·水手风衣"
	case "shiori_05_neko_maid.vrm":
		return "樱粉猫耳·经典女仆"
	default:
		name := filename
		if idx := strings.LastIndex(name, "."); idx > 0 {
			name = name[:idx]
		}
		return name
	}
}

type TrayController struct {
	hwnd  uintptr
	hIcon uintptr
	added bool
}

func NewTrayController(hwnd, hIcon uintptr) *TrayController {
	return &TrayController{hwnd: hwnd, hIcon: hIcon}
}

func (t *TrayController) Add(tooltip string) {
	if t.added {
		return
	}
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = t.hwnd
	nid.UID = 1
	nid.UFlags = nifMessage | nifIcon | nifTip
	nid.UCallbackMessage = wmAppTray
	nid.HIcon = t.hIcon
	tipUTF16, _ := windows.UTF16FromString(tooltip)
	copy(nid.SzTip[:], tipUTF16)

	_, _, _ = procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
	t.added = true
}

func (t *TrayController) Remove() {
	if !t.added {
		return
	}
	var nid notifyIconDataW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = t.hwnd
	nid.UID = 1
	_, _, _ = procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
	t.added = false
}

func appendMenuItem(hMenu uintptr, id uintptr, label string, checked bool) {
	flags := uintptr(mfString)
	if checked {
		flags |= mfChecked
	}
	_, _, _ = procAppendMenuW.Call(hMenu, flags, id, uintptr(unsafe.Pointer(utf16Ptr(label))))
}

func appendMenuSeparator(hMenu uintptr) {
	_, _, _ = procAppendMenuW.Call(hMenu, mfSeparator, 0, 0)
}

func appendSubMenu(hMenu uintptr, subMenu uintptr, label string) {
	_, _, _ = procAppendMenuW.Call(hMenu, mfPopup|mfString, subMenu, uintptr(unsafe.Pointer(utf16Ptr(label))))
}

func (t *TrayController) ShowContextMenu(
	cfg PetConfig,
	pomodoroActive bool,
	vrmList []VrmCatalogEntry,
	vrmaList []VrmaCatalogEntry,
	wsHookOn bool,
	globalHookOn bool,
) uint32 {
	hMenu, _, _ := procCreatePopupMenu.Call()
	if hMenu == 0 {
		return 0
	}
	defer procDestroyMenu.Call(hMenu)

	appendMenuItem(hMenu, cmdModeVRM, "模式：AIRI 3D 伴侣 (VRM / GLB)", cfg.Mode == "vrm")
	appendMenuItem(hMenu, cmdModeChibi, "模式：Q 版全屏漫游桌宠", cfg.Mode == "chibi")
	appendMenuItem(hMenu, cmdModeLive2D, "模式：2D Live2D 伴侣", cfg.Mode == "live2d")
	if cfg.Mode == "chibi" {
		appendMenuItem(hMenu, cmdToggleRoam, "Q 版：允许全屏跑跳与爬边", cfg.RoamEnabled)
	}
	appendMenuSeparator(hMenu)

	if len(vrmList) > 0 {
		subVrm, _, _ := procCreatePopupMenu.Call()
		if subVrm != 0 {
			activeLower := strings.ToLower(cfg.VrmFile)
			if activeLower == "" {
				activeLower = strings.ToLower(vrmList[0].Name)
			}
			maxShow := len(vrmList)
			if maxShow > 16 {
				maxShow = 16
			}
			for i := 0; i < maxShow; i++ {
				item := vrmList[i]
				checked := cfg.Mode == "vrm" && strings.ToLower(item.Name) == activeLower
				appendMenuItem(subVrm, uintptr(cmdVrmBase+i), friendlyVrmMenuLabel(item.Name), checked)
			}
			appendMenuSeparator(subVrm)
			appendMenuItem(subVrm, cmdOpenVrmDir, "打开 3D 模型目录（assets\\vrm）", false)
			appendSubMenu(hMenu, subVrm, "3D 换装（已载入模型）")
		}
	}

	if cfg.Mode == "vrm" {
		subMotion, _, _ := procCreatePopupMenu.Call()
		if subMotion != 0 {
			if len(vrmaList) > 0 {
				maxShow := len(vrmaList)
				if maxShow > 32 {
					maxShow = 32
				}
				for i := 0; i < maxShow; i++ {
					appendMenuItem(subMotion, uintptr(cmdVrmaBase+i), friendlyVrmaMenuLabel(vrmaList[i].Name), false)
				}
				appendMenuSeparator(subMotion)
				appendMenuItem(subMotion, cmdOpenVrmaDir, "打开动捕动作目录（拖入 .vrma 即用）", false)
			} else {
				appendMenuItem(subMotion, cmdActionHeart, "双手比心心", false)
				appendMenuItem(subMotion, cmdActionWave, "元气挥手打招呼", false)
				appendMenuItem(subMotion, cmdActionWink, "剪刀手歪头 Wink", false)
				appendMenuItem(subMotion, cmdActionSpin, "轻盈转圈展示", false)
				appendMenuItem(subMotion, cmdActionCheer, "开心欢呼小跳", false)
				appendMenuItem(subMotion, cmdActionShy, "害羞双拳晃身", false)
				appendMenuItem(subMotion, cmdActionStretch, "慵懒伸懒腰", false)
			}
			appendSubMenu(hMenu, subMotion, "3D 动捕动作（VRMA）")
		}
		appendMenuSeparator(hMenu)
	}

	appendMenuItem(hMenu, cmdFrameBust, "构图：半身近景", cfg.Framing == "bust")
	appendMenuItem(hMenu, cmdFrameFull, "构图：全身立绘", cfg.Framing == "full")
	if cfg.Mode == "live2d" {
		appendMenuItem(hMenu, cmdFormMaiden, "Live2D 形态：少女 (Maiden)", cfg.Form == "maiden")
		appendMenuItem(hMenu, cmdFormPetite, "Live2D 形态：娇小 (Petite)", cfg.Form == "petite")
	}
	appendMenuItem(hMenu, cmdOpenVrmDir, "打开 3D 模型目录（assets\\vrm）", false)
	appendMenuItem(hMenu, cmdOpenVrmaDir, "打开动捕动作目录（assets\\vrm\\animations）", false)
	appendMenuSeparator(hMenu)

	// Exclusive Shiori Copilot & Companion submenus
	subAgy, _, _ := procCreatePopupMenu.Call()
	if subAgy != 0 {
		appendMenuItem(subAgy, cmdAgyInstallWs, "绑定当前工作区 Hook (E:\\Gemini)", wsHookOn)
		appendMenuItem(subAgy, cmdAgyInstallGlobal, "绑定全局 Antigravity Hook（所有项目）", globalHookOn)
		appendMenuSeparator(subAgy)
		appendMenuItem(subAgy, cmdAgySimThink, "联调测试：模拟开始思考", false)
		appendMenuItem(subAgy, cmdAgySimDone, "联调测试：模拟任务完工庆祝", false)
		appendMenuItem(subAgy, cmdAgySimError, "联调测试：模拟工具报错提醒", false)
		appendSubMenu(hMenu, subAgy, "Antigravity 任务联动")
	}

	subMobile, _, _ := procCreatePopupMenu.Call()
	if subMobile != 0 {
		lanLabel := "开启手机局域网进度看板"
		if cfg.LanEnabled {
			lanLabel = "手机局域网看板已开启（点击关闭）"
		}
		appendMenuItem(subMobile, cmdToggleLan, lanLabel, cfg.LanEnabled)
		appendMenuItem(subMobile, cmdOpenPair, "打开手机配对二维码与陪伴手账", false)
		appendMenuItem(subMobile, cmdRotateLanPin, "重置 6 位安全口令 PIN ("+cfg.LanToken+")", false)
		appendSubMenu(hMenu, subMobile, "手机进度看板与陪伴手账")
	}

	subGuard, _, _ := procCreatePopupMenu.Call()
	if subGuard != 0 {
		appendMenuItem(subGuard, cmdToggleAutoHide, "全屏游戏/视频自动隐身避让", cfg.AutoHideFullscreen)
		appendMenuItem(subGuard, cmdToggleBreak, "连续专注 45 分钟伸懒腰提醒", cfg.BreakReminderMin > 0)
		appendMenuItem(subGuard, cmdToggleChime, "任务完工轻柔提示音", cfg.ChimeEnabled)
		appendMenuItem(subGuard, cmdToggleAutoOutfit, "按早/午/晚/深夜自动时光换装", cfg.AutoOutfitByTime)
		appendSubMenu(hMenu, subGuard, "场景守护与时光换装")
	}
	appendMenuSeparator(hMenu)

	appendMenuItem(hMenu, cmdScale65, "体积缩放：65%（迷你）", cfg.Scale < 0.75)
	appendMenuItem(hMenu, cmdScale85, "体积缩放：85%（小巧）", cfg.Scale >= 0.75 && cfg.Scale < 0.93)
	appendMenuItem(hMenu, cmdScale100, "体积缩放：100%（默认）", cfg.Scale >= 0.93 && cfg.Scale < 1.13)
	appendMenuItem(hMenu, cmdScale125, "体积缩放：125%", cfg.Scale >= 1.13 && cfg.Scale < 1.38)
	appendMenuItem(hMenu, cmdScale150, "体积缩放：150%", cfg.Scale >= 1.38)
	appendMenuSeparator(hMenu)

	appendMenuItem(hMenu, cmdToggleFade, "AIRI 悬停半透避让 (Shift+Alt+I)", cfg.FadeOnHover)
	appendMenuItem(hMenu, cmdChristmas, "平安夜初雪模式", cfg.ChristmasMode)
	if pomodoroActive {
		appendMenuItem(hMenu, cmdPomodoroStop, "停止专注番茄钟", true)
	} else {
		appendMenuItem(hMenu, cmdPomodoroStart, "专注番茄钟（25 分钟）", false)
	}
	appendMenuSeparator(hMenu)

	appendMenuItem(hMenu, cmdToggleLock, "锁定位置", cfg.Locked)
	appendMenuItem(hMenu, cmdToggleGhost, "幽灵穿透模式（只看不可点）", cfg.GhostMode)
	appendMenuSeparator(hMenu)

	appendMenuItem(hMenu, cmdOpenStudio, "打开 Live2D 参数调试台", false)
	appendMenuItem(hMenu, cmdResetPos, "复位到任务栏右下角", false)
	appendMenuSeparator(hMenu)

	appendMenuItem(hMenu, cmdExit, "退出 Shiori", false)

	pt, _ := getCursorPos()
	_, _, _ = procSetForegroundWindow.Call(t.hwnd)
	cmd, _, _ := procTrackPopupMenu.Call(
		hMenu,
		tpmRightButton|tpmBottomAlign|tpmReturnCmd,
		uintptr(pt.X),
		uintptr(pt.Y),
		0,
		t.hwnd,
		0,
	)
	// Required by Windows TrackPopupMenu docs so menu dismisses cleanly
	_, _, _ = procPostMessageW.Call(t.hwnd, 0, 0, 0)
	return uint32(cmd)
}
