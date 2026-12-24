package main

import (
	"math"
	"math/rand"
)

// ChibiAction represents the animation/behavior pose rendered by the frontend ChibiPlayer.
type ChibiAction string

const (
	ChibiIdle  ChibiAction = "idle"
	ChibiWalk  ChibiAction = "walk"
	ChibiRun   ChibiAction = "run"
	ChibiJump  ChibiAction = "jump"
	ChibiFall  ChibiAction = "fall"
	ChibiSit   ChibiAction = "sit"
	ChibiSleep ChibiAction = "sleep"
	ChibiClimb ChibiAction = "climb"
	ChibiDrag  ChibiAction = "drag"
	ChibiHappy ChibiAction = "happy"
)

type ChibiTelemetry struct {
	Action        ChibiAction `json:"action"`
	Facing        int         `json:"facing"` // 1 = right, -1 = left
	Vx            float64     `json:"vx"`
	Vy            float64     `json:"vy"`
	OnGround      bool        `json:"onGround"`
	WallSide      string      `json:"wallSide"` // "", "left", "right"
	LandingImpact float64     `json:"landingImpact"`
}

// ChibiRoamEngine drives native 60Hz full-screen roaming physics and autonomous AI
// for the tiny Q-version Shiori window across the entire Windows work area.
type ChibiRoamEngine struct {
	X             float64
	Y             float64
	Vx            float64
	Vy            float64
	Facing        int // 1 = right, -1 = left
	Action        ChibiAction
	OnGround      bool
	WallSide      string // "", "left", "right"
	LandingImpact float64

	stateTimer float64
	rng        *rand.Rand

	// Optional cursor attraction for playful chase moments
	cursorX   float64
	cursorY   float64
	hasCursor bool
}

const (
	chibiGravity      = 1580.0
	chibiWalkSpeedMin = 72.0
	chibiWalkSpeedMax = 108.0
	chibiRunSpeedMin  = 185.0
	chibiRunSpeedMax  = 245.0
	chibiClimbSpeed   = 56.0
	chibiWallBounce   = 0.42
)

func NewChibiRoamEngine(startX, startY int32, seed int64) *ChibiRoamEngine {
	return &ChibiRoamEngine{
		X:          float64(startX),
		Y:          float64(startY),
		Facing:     -1,
		Action:     ChibiIdle,
		OnGround:   true,
		stateTimer: 1.4,
		rng:        rand.New(rand.NewSource(seed)),
	}
}

func (e *ChibiRoamEngine) SetPosition(x, y int32, workArea Rect, winH int32) {
	e.X = float64(x)
	e.Y = float64(y)
	floorY := float64(workArea.Bottom - winH)
	e.OnGround = math.Abs(e.Y-floorY) <= 4
	if e.OnGround {
		e.Y = floorY
		e.Vy = 0
	}
}

func (e *ChibiRoamEngine) UpdateCursor(gx, gy int32) {
	e.cursorX = float64(gx)
	e.cursorY = float64(gy)
	e.hasCursor = true
}

func (e *ChibiRoamEngine) BeginDrag() {
	e.Action = ChibiDrag
	e.Vx = 0
	e.Vy = 0
	e.OnGround = false
	e.WallSide = ""
	e.LandingImpact = 0
}

func (e *ChibiRoamEngine) EndDrag(x, y int32, throwVx, throwVy float64, workArea Rect, winW, winH int32) {
	e.X = float64(x)
	e.Y = float64(y)
	e.WallSide = ""
	e.LandingImpact = 0

	// Clamp throw velocity to playful yet controllable range
	e.Vx = clampFloat(throwVx*0.65, -720, 720)
	e.Vy = clampFloat(throwVy*0.55, -620, 520)

	if e.Vx > 40 {
		e.Facing = 1
	} else if e.Vx < -40 {
		e.Facing = -1
	}

	floorY := float64(workArea.Bottom - winH)
	if e.Y >= floorY-10 && e.Vy >= -40 {
		e.Y = floorY
		e.Vx = 0
		e.Vy = 0
		e.OnGround = true
		e.Action = ChibiIdle
		e.LandingImpact = 0.45
		e.stateTimer = 1.2
	} else {
		e.OnGround = false
		e.Action = ChibiFall
		e.stateTimer = 3.0
	}
	_ = winW
}

func (e *ChibiRoamEngine) TriggerHappyHop() {
	if e.Action == ChibiDrag {
		return
	}
	e.WallSide = ""
	e.Action = ChibiHappy
	if e.OnGround {
		e.Vy = -340
		e.OnGround = false
	}
	e.Vx *= 0.25
	e.stateTimer = 1.15
}

func (e *ChibiRoamEngine) WakeIfSleeping() bool {
	if e.Action == ChibiSleep {
		e.Action = ChibiIdle
		e.stateTimer = 1.6
		return true
	}
	return false
}

func (e *ChibiRoamEngine) SetQuietRest(workArea Rect, winW, winH int32) {
	e.Vx = 0
	e.Vy = 0
	e.WallSide = ""
	floorY := float64(workArea.Bottom - winH)
	if e.Y < floorY {
		e.Y = floorY
	}
	e.OnGround = true
	if e.X < float64(workArea.Left) {
		e.X = float64(workArea.Left)
	}
	maxX := float64(workArea.Right - winW)
	if e.X > maxX {
		e.X = maxX
	}
	e.Action = ChibiSit
	e.stateTimer = 3.0
}

// Step advances physics and autonomous roaming behavior by dtSec.
// Returns updated window coordinates and whether the action/facing changed meaningfully.
func (e *ChibiRoamEngine) Step(dtSec float64, workArea Rect, winW, winH int32, roamEnabled bool, quiet bool) (int32, int32, bool) {
	dt := clampFloat(dtSec, 0.001, 0.05)
	prevAction := e.Action
	prevFacing := e.Facing
	e.LandingImpact = 0

	if e.Action == ChibiDrag {
		return int32(math.Round(e.X)), int32(math.Round(e.Y)), false
	}

	minX := float64(workArea.Left)
	maxX := float64(workArea.Right - winW)
	if maxX < minX {
		maxX = minX
	}
	minY := float64(workArea.Top)
	floorY := float64(workArea.Bottom - winH)
	if floorY < minY {
		floorY = minY
	}

	// Quiet mode (fullscreen game/video): gently settle on taskbar
	if quiet {
		if !e.OnGround {
			e.Vy += chibiGravity * dt
			e.Y += e.Vy * dt
			if e.Y >= floorY {
				e.Y = floorY
				e.Vy = 0
				e.Vx = 0
				e.OnGround = true
				e.Action = ChibiSit
			}
		} else {
			e.Vx = 0
			e.Action = ChibiSit
		}
		return int32(math.Round(e.X)), int32(math.Round(e.Y)), e.Action != prevAction || e.Facing != prevFacing
	}

	// Wall climbing behavior
	if e.Action == ChibiClimb {
		e.stateTimer -= dt
		e.Y += e.Vy * dt
		topStop := minY + float64(workArea.Height())*0.18
		if e.Y <= topStop {
			e.Y = topStop
			e.Vy = 0
		}
		if e.stateTimer <= 0 || !roamEnabled {
			// Hop playfully off the wall back into the desktop!
			if e.WallSide == "left" {
				e.Facing = 1
				e.Vx = 145 + e.rng.Float64()*70
			} else {
				e.Facing = -1
				e.Vx = -(145 + e.rng.Float64()*70)
			}
			e.Vy = -260
			e.WallSide = ""
			e.OnGround = false
			e.Action = ChibiJump
			e.stateTimer = 2.0
		}
		return int32(math.Round(e.X)), int32(math.Round(e.Y)), e.Action != prevAction || e.Facing != prevFacing
	}

	// Airborne physics (jump, fall, or happy hop)
	if !e.OnGround {
		e.Vy += chibiGravity * dt
		e.X += e.Vx * dt
		e.Y += e.Vy * dt
		// Gentle air drag
		e.Vx *= math.Pow(0.88, dt)

		if e.X <= minX {
			e.X = minX
			e.Vx = math.Abs(e.Vx) * chibiWallBounce
			e.Facing = 1
		} else if e.X >= maxX {
			e.X = maxX
			e.Vx = -math.Abs(e.Vx) * chibiWallBounce
			e.Facing = -1
		}

		if e.Y < minY {
			e.Y = minY
			if e.Vy < 0 {
				e.Vy = -e.Vy * 0.25
			}
		}

		if e.Y >= floorY {
			impact := clampFloat(e.Vy/680.0, 0.2, 1.0)
			e.Y = floorY
			e.Vy = 0
			e.Vx *= 0.25
			e.OnGround = true
			e.LandingImpact = impact
			if e.Action == ChibiHappy && e.stateTimer > 0.25 {
				// Second tiny joyful bounce
				e.Vy = -210
				e.OnGround = false
			} else {
				e.Vx = 0
				e.Action = ChibiIdle
				e.stateTimer = 0.8 + e.rng.Float64()*1.2
			}
		} else if e.Action == ChibiJump && e.Vy > 90 {
			e.Action = ChibiFall
		}

		return int32(math.Round(e.X)), int32(math.Round(e.Y)), e.Action != prevAction || e.Facing != prevFacing || e.LandingImpact > 0
	}

	// Grounded behavior
	e.Y = floorY
	e.stateTimer -= dt

	if !roamEnabled {
		e.Vx = 0
		if e.Action != ChibiSit && e.Action != ChibiSleep && e.Action != ChibiHappy {
			e.Action = ChibiSit
		}
		if e.Action == ChibiHappy && e.stateTimer <= 0 {
			e.Action = ChibiSit
		}
		return int32(math.Round(e.X)), int32(math.Round(e.Y)), e.Action != prevAction || e.Facing != prevFacing
	}

	// Move horizontally while walking or running
	if e.Action == ChibiWalk || e.Action == ChibiRun {
		e.X += e.Vx * dt

		hitLeft := e.X <= minX
		hitRight := e.X >= maxX
		if hitLeft || hitRight {
			if hitLeft {
				e.X = minX
			} else {
				e.X = maxX
			}
			// 38% chance to climb the screen edge like classic Shimeji!
			if e.rng.Float64() < 0.38 {
				e.Action = ChibiClimb
				e.Vx = 0
				e.Vy = -chibiClimbSpeed
				e.OnGround = false
				if hitLeft {
					e.WallSide = "left"
					e.Facing = -1
				} else {
					e.WallSide = "right"
					e.Facing = 1
				}
				e.stateTimer = 2.4 + e.rng.Float64()*2.6
				return int32(math.Round(e.X)), int32(math.Round(e.Y)), true
			}
			// Otherwise turn around smoothly
			if hitLeft {
				e.Facing = 1
				e.Vx = math.Abs(e.Vx)
			} else {
				e.Facing = -1
				e.Vx = -math.Abs(e.Vx)
			}
		}
	}

	if e.stateTimer <= 0 {
		e.pickNextBehavior(minX, maxX, winW)
	}

	return int32(math.Round(e.X)), int32(math.Round(e.Y)), e.Action != prevAction || e.Facing != prevFacing
}

func (e *ChibiRoamEngine) pickNextBehavior(minX, maxX float64, winW int32) {
	roll := e.rng.Float64()

	// Bias direction away from near edges, or playfully toward the cursor sometimes
	chooseDir := func() int {
		if e.X < minX+90 {
			return 1
		}
		if e.X > maxX-90 {
			return -1
		}
		if e.hasCursor && e.rng.Float64() < 0.45 {
			centerX := e.X + float64(winW)*0.5
			if math.Abs(e.cursorX-centerX) > 90 {
				if e.cursorX > centerX {
					return 1
				}
				return -1
			}
		}
		if e.rng.Float64() < 0.5 {
			return 1
		}
		return -1
	}

	switch {
	case roll < 0.36:
		// Casual taskbar walk
		dir := chooseDir()
		e.Facing = dir
		speed := chibiWalkSpeedMin + e.rng.Float64()*(chibiWalkSpeedMax-chibiWalkSpeedMin)
		e.Vx = float64(dir) * speed
		e.Action = ChibiWalk
		e.stateTimer = 2.2 + e.rng.Float64()*3.4

	case roll < 0.58:
		// Energetic dash across the screen!
		dir := chooseDir()
		e.Facing = dir
		speed := chibiRunSpeedMin + e.rng.Float64()*(chibiRunSpeedMax-chibiRunSpeedMin)
		e.Vx = float64(dir) * speed
		e.Action = ChibiRun
		e.stateTimer = 1.4 + e.rng.Float64()*2.0

	case roll < 0.72:
		// Playful forward hop!
		dir := chooseDir()
		e.Facing = dir
		e.Vx = float64(dir) * (115 + e.rng.Float64()*95)
		e.Vy = -(390 + e.rng.Float64()*140)
		e.OnGround = false
		e.Action = ChibiJump
		e.stateTimer = 1.8

	case roll < 0.86:
		// Sit on the taskbar and dangle feet
		e.Vx = 0
		e.Action = ChibiSit
		e.stateTimer = 3.2 + e.rng.Float64()*4.2

	case roll < 0.94:
		// Stand idle and glance around
		e.Vx = 0
		e.Action = ChibiIdle
		e.stateTimer = 1.8 + e.rng.Float64()*2.4

	default:
		// Cozy nap
		e.Vx = 0
		e.Action = ChibiSleep
		e.stateTimer = 6.0 + e.rng.Float64()*5.5
	}
}

func (e *ChibiRoamEngine) Telemetry() ChibiTelemetry {
	return ChibiTelemetry{
		Action:        e.Action,
		Facing:        e.Facing,
		Vx:            e.Vx,
		Vy:            e.Vy,
		OnGround:      e.OnGround,
		WallSide:      e.WallSide,
		LandingImpact: e.LandingImpact,
	}
}
