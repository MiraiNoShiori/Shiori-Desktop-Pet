package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"unsafe"
)

// buildShioriTrayIconDIB generates a crisp 32x32 32-bit BGRA sakura-pink Shiori badge
// formatted as a Windows BITMAPINFOHEADER + XOR BGRA pixels + AND mask suitable for
// CreateIconFromResourceEx.
func buildShioriTrayIconDIB() []byte {
	const size = 32
	var buf bytes.Buffer

	// BITMAPINFOHEADER (40 bytes)
	_ = binary.Write(&buf, binary.LittleEndian, uint32(40))         // biSize
	_ = binary.Write(&buf, binary.LittleEndian, int32(size))        // biWidth
	_ = binary.Write(&buf, binary.LittleEndian, int32(size*2))      // biHeight (XOR + AND)
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))          // biPlanes
	_ = binary.Write(&buf, binary.LittleEndian, uint16(32))         // biBitCount
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))          // biCompression (BI_RGB)
	_ = binary.Write(&buf, binary.LittleEndian, uint32(size*size*4))
	_ = binary.Write(&buf, binary.LittleEndian, int32(0))
	_ = binary.Write(&buf, binary.LittleEndian, int32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(0))

	// Bottom-up 32x32 BGRA pixels: warm cream circle, sakura border, 5-petal sakura bloom
	cx := float64(size-1) / 2.0
	cy := float64(size-1) / 2.0

	for y := size - 1; y >= 0; y-- {
		for x := 0; x < size; x++ {
			dx := float64(x) - cx
			dy := float64(y) - cy
			r := math.Hypot(dx, dy)
			ang := math.Atan2(dy, dx)

			var cr, cg, cb, ca uint8

			if r <= 14.8 {
				// Smooth anti-aliased outer edge
				edgeAlpha := 1.0
				if r > 13.8 {
					edgeAlpha = 14.8 - r
				}
				if r > 12.2 {
					// Sakura pink rim (#E89AAB)
					cr, cg, cb = 232, 154, 171
				} else {
					// Warm cream base (#FAF4EC)
					cr, cg, cb = 250, 244, 236

					// 5-petal sakura blossom centered inside
					petalR := 6.8 + 3.2*math.Cos(5*ang-math.Pi/2)
					if r <= petalR {
						t := r / 10.0
						cr = uint8(244 - t*22)
						cg = uint8(168 - t*38)
						cb = uint8(186 - t*32)
					}
					// Golden stamen center (#E5B869)
					if r <= 2.7 {
						cr, cg, cb = 235, 190, 108
					}
				}
				ca = uint8(clampFloat(edgeAlpha*255.0, 0, 255))
			}

			buf.WriteByte(cb)
			buf.WriteByte(cg)
			buf.WriteByte(cr)
			buf.WriteByte(ca)
		}
	}

	// AND mask (1 bit per pixel, 4 bytes per row * 32 rows = 128 zero bytes since 32-bit alpha is used)
	buf.Write(make([]byte, (size/8)*size))
	return buf.Bytes()
}

func createShioriIcon() uintptr {
	dib := buildShioriTrayIconDIB()
	hIcon, _, _ := procCreateIconFromResourceEx.Call(
		uintptr(unsafe.Pointer(&dib[0])),
		uintptr(len(dib)),
		1,          // fIcon = TRUE
		0x00030000, // dwVer
		32,
		32,
		0, // LR_DEFAULTCOLOR
	)
	return hIcon
}
