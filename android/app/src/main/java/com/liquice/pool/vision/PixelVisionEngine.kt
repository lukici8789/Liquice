package com.liquice.pool.vision

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

data class PixelFrame(val width: Int, val height: Int, val argb: IntArray) {
    init {
        require(width > 0 && height > 0) { "Frame dimensions must be positive." }
        require(argb.size == width * height) { "Frame pixel count does not match its dimensions." }
    }

    fun red(x: Int, y: Int): Double = ((argb[y * width + x] ushr 16) and 0xff).toDouble()
    fun green(x: Int, y: Int): Double = ((argb[y * width + x] ushr 8) and 0xff).toDouble()
    fun blue(x: Int, y: Int): Double = (argb[y * width + x] and 0xff).toDouble()
}

class PixelVisionEngine(
    private val feltThreshold: Double = 52.0,
) {
    private data class Pixel(val x: Int, val y: Int, val r: Double, val g: Double, val b: Double)

    fun analyze(
        frameId: Long,
        captureTimestampMs: Long,
        frame: PixelFrame,
        polygon: List<Point>,
        felt: Rgb,
    ): VisionResult {
        val startedAt = System.nanoTime()
        val balls = detectBalls(frame, polygon, felt)
        val cueIndex = selectCueBall(balls)
        val aim = cueIndex?.let { index ->
            estimateCueAim(frame, balls[index], balls.filterIndexed { i, _ -> i != index }, felt)
        }
        val elapsedMs = (System.nanoTime() - startedAt) / 1_000_000.0
        return VisionResult(frameId, captureTimestampMs, elapsedMs, balls, cueIndex, aim)
    }

    fun detectBalls(
        frame: PixelFrame,
        polygon: List<Point>,
        felt: Rgb,
        step: Int = if (frame.width > 360) 2 else 1,
    ): List<RawBall> {
        val width = frame.width
        val height = frame.height
        if (width < 4 || height < 4 || polygon.size < 3 || step <= 0) return emptyList()
        val gridWidth = ceil(width.toDouble() / step).toInt()
        val gridHeight = ceil(height.toDouble() / step).toInt()
        val mask = ByteArray(gridWidth * gridHeight)
        val seen = ByteArray(gridWidth * gridHeight)

        for (gridY in 0 until gridHeight) {
            val y = min(height - 1, gridY * step + (step shr 1))
            for (gridX in 0 until gridWidth) {
                val x = min(width - 1, gridX * step + (step shr 1))
                if (!pointInPolygon(x.toDouble(), y.toDouble(), polygon)) continue
                val color = Rgb(frame.red(x, y), frame.green(x, y), frame.blue(x, y))
                if (colorDistance(color, felt) > feltThreshold) {
                    mask[gridY * gridWidth + gridX] = 1
                }
            }
        }

        val found = ArrayList<RawBall>()
        val stack = IntArray(mask.size)
        for (start in mask.indices) {
            if (mask[start].toInt() == 0 || seen[start].toInt() != 0) continue
            val pixels = ArrayList<Pixel>()
            var stackSize = 0
            stack[stackSize++] = start
            seen[start] = 1
            while (stackSize > 0) {
                val current = stack[--stackSize]
                val gridX = current % gridWidth
                val gridY = current / gridWidth
                val x = min(width - 1, gridX * step + (step shr 1))
                val y = min(height - 1, gridY * step + (step shr 1))
                pixels += Pixel(x, y, frame.red(x, y), frame.green(x, y), frame.blue(x, y))
                if (pixels.size > 6000) continue
                val neighbors = intArrayOf(current - 1, current + 1, current - gridWidth, current + gridWidth)
                for (neighbor in neighbors) {
                    if (neighbor < 0 || neighbor >= mask.size || seen[neighbor].toInt() != 0 ||
                        mask[neighbor].toInt() == 0
                    ) continue
                    val neighborX = neighbor % gridWidth
                    if (abs(neighborX - gridX) > 1) continue
                    seen[neighbor] = 1
                    stack[stackSize++] = neighbor
                }
            }
            emitFrom(pixels, step, found)
        }

        found.sortByDescending { it.confidence }
        val kept = ArrayList<RawBall>()
        for (ball in found) {
            if (kept.any {
                    hypot(it.x - ball.x, it.y - ball.y) < min(it.radius, ball.radius) * 0.75
                }
            ) continue
            kept += ball
        }
        return kept
    }

    fun selectCueBall(balls: List<RawBall>): Int? {
        var bestIndex = -1
        var bestScore = 0.0
        for (index in balls.indices) {
            val ball = balls[index]
            if (ball.luma < 175.0 || ball.saturation > 0.28) continue
            val score = ball.luma * ball.confidence
            if (score > bestScore) {
                bestScore = score
                bestIndex = index
            }
        }
        return bestIndex.takeIf { it >= 0 }
    }

    fun estimateCueAim(
        frame: PixelFrame,
        cue: RawBall,
        others: List<RawBall>,
        felt: Rgb,
    ): AimEstimate? {
        val radius0 = max(4.0, cue.radius)
        val radius1 = radius0 * 1.15
        val radius2 = radius0 * 9.0
        val shaftPixels = ArrayList<Point>()
        val linePixels = ArrayList<Point>()
        val x0 = max(0, floor(cue.x - radius2).toInt())
        val y0 = max(0, floor(cue.y - radius2).toInt())
        val x1 = min(frame.width - 1, ceil(cue.x + radius2).toInt())
        val y1 = min(frame.height - 1, ceil(cue.y + radius2).toInt())
        val scanStep = if (radius2 > 80.0) 2 else 1

        for (y in y0..y1 step scanStep) {
            for (x in x0..x1 step scanStep) {
                val dx = x - cue.x
                val dy = y - cue.y
                val distance = hypot(dx, dy)
                if (distance < radius1 || distance > radius2) continue
                if (others.any { hypot(x - it.x, y - it.y) < it.radius * 1.05 }) continue
                val color = Rgb(frame.red(x, y), frame.green(x, y), frame.blue(x, y))
                when {
                    isShaft(color, felt) -> shaftPixels += Point(x.toDouble(), y.toDouble())
                    isAimLine(color, felt) -> linePixels += Point(x.toDouble(), y.toDouble())
                }
            }
        }

        val useShaft = shaftPixels.size >= max(12.0, radius0 * 2.0)
        val samples = if (useShaft) shaftPixels else linePixels
        if (!useShaft && linePixels.size < max(10.0, radius0 * 1.5)) return null

        val center = Point(samples.sumOf { it.x } / samples.size, samples.sumOf { it.y } / samples.size)
        val raw = if (useShaft) {
            Point(cue.x - center.x, cue.y - center.y)
        } else {
            Point(center.x - cue.x, center.y - cue.y)
        }
        val direction = normalize(raw) ?: return null

        var along = 0.0
        var across = 0.0
        for (point in samples) {
            val vx = point.x - center.x
            val vy = point.y - center.y
            val a = vx * direction.x + vy * direction.y
            val c = vx * -direction.y + vy * direction.x
            along += a * a
            across += c * c
        }
        val elongation = along / max(1.0, across)
        if (elongation < 1.35) return null
        val confidence = min(1.0, max(0.0, (elongation - 1.2) / 3.0)) *
            min(1.0, samples.size / (radius0 * 6.0))
        if (confidence < 0.15) return null
        return AimEstimate(
            direction.x,
            direction.y,
            confidence,
            samples.size,
            if (useShaft) AimEstimate.Source.SHAFT else AimEstimate.Source.AIM_LINE,
        )
    }

    private fun pointInPolygon(x: Double, y: Double, polygon: List<Point>): Boolean {
        var inside = false
        var j = polygon.lastIndex
        for (i in polygon.indices) {
            val yi = polygon[i].y
            val yj = polygon[j].y
            val xi = polygon[i].x
            val xj = polygon[j].x
            if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
                inside = !inside
            }
            j = i
        }
        return inside
    }

    private fun clusterStats(pixels: List<Pixel>, step: Int): RawBall? {
        if (pixels.size < 8) return null
        var sumX = 0.0
        var sumY = 0.0
        var sumR = 0.0
        var sumG = 0.0
        var sumB = 0.0
        var minX = Int.MAX_VALUE
        var minY = Int.MAX_VALUE
        var maxX = Int.MIN_VALUE
        var maxY = Int.MIN_VALUE
        for (pixel in pixels) {
            sumX += pixel.x
            sumY += pixel.y
            sumR += pixel.r
            sumG += pixel.g
            sumB += pixel.b
            minX = min(minX, pixel.x)
            minY = min(minY, pixel.y)
            maxX = max(maxX, pixel.x)
            maxY = max(maxY, pixel.y)
        }
        val x = sumX / pixels.size
        val y = sumY / pixels.size
        val boxWidth = max(step, maxX - minX + step)
        val boxHeight = max(step, maxY - minY + step)
        val aspect = min(boxWidth, boxHeight).toDouble() / max(boxWidth, boxHeight)
        val fill = pixels.size.toDouble() * step * step / (boxWidth * boxHeight)
        if (aspect < 0.62 || fill < 0.42) return null
        val radius = sqrt(pixels.size / PI) * step
        if (radius < 3.5 || radius > 72.0) return null
        val color = Rgb(sumR / pixels.size, sumG / pixels.size, sumB / pixels.size)
        val light = luma(color.r, color.g, color.b)
        val sat = saturation(color.r, color.g, color.b)
        val circularity = aspect * min(1.0, fill / 0.55)
        val confidence = max(0.0, min(1.0, circularity * 0.85 + 0.15))
        if (confidence < 0.5) return null
        return RawBall(x, y, radius, confidence, light, sat, color)
    }

    private fun emitFrom(pixels: List<Pixel>, step: Int, output: MutableList<RawBall>) {
        val direct = clusterStats(pixels, step)
        if (direct != null) {
            output += direct
            return
        }
        if (pixels.size < 20) return
        val (groupA, groupB) = splitByColor(pixels)
        listOf(groupA, groupB).forEach { group -> clusterStats(group, step)?.let(output::add) }
    }

    private fun splitByColor(pixels: List<Pixel>): Pair<List<Pixel>, List<Pixel>> {
        var a = pixels[0]
        var b = pixels[0]
        var maxDistance = -1.0
        val stride = max(1, pixels.size / 24)
        var i = 0
        while (i < pixels.size) {
            var j = i + 1
            while (j < pixels.size) {
                val distance = colorDistance(pixels[i].rgb(), pixels[j].rgb())
                if (distance > maxDistance) {
                    maxDistance = distance
                    a = pixels[i]
                    b = pixels[j]
                }
                j += stride
            }
            i += stride
        }
        if (maxDistance < 50.0) return pixels to emptyList()
        var centerA = a.rgb()
        var centerB = b.rgb()
        var groupA: List<Pixel> = emptyList()
        var groupB: List<Pixel> = emptyList()
        var iteration = 0
        while (iteration < 4) {
            val aPixels = ArrayList<Pixel>()
            val bPixels = ArrayList<Pixel>()
            for (pixel in pixels) {
                if (colorDistance(pixel.rgb(), centerA) <= colorDistance(pixel.rgb(), centerB)) {
                    aPixels += pixel
                } else {
                    bPixels += pixel
                }
            }
            if (aPixels.isEmpty() || bPixels.isEmpty()) break
            groupA = aPixels
            groupB = bPixels
            centerA = averageColor(groupA)
            centerB = averageColor(groupB)
            iteration++
        }
        return groupA to groupB
    }

    private fun averageColor(pixels: List<Pixel>): Rgb = Rgb(
        pixels.sumOf { it.r } / pixels.size,
        pixels.sumOf { it.g } / pixels.size,
        pixels.sumOf { it.b } / pixels.size,
    )

    private fun Pixel.rgb() = Rgb(r, g, b)

    private fun isShaft(color: Rgb, felt: Rgb): Boolean {
        if (colorDistance(color, felt) < 46.0) return false
        return color.r > 130.0 && color.g > 55.0 && color.g < color.r * 0.9 &&
            color.b < color.g * 0.82 && color.r - color.b > 45.0
    }

    private fun isAimLine(color: Rgb, felt: Rgb): Boolean {
        if (luma(color.r, color.g, color.b) < 214.0) return false
        if (colorDistance(color, felt) < 46.0) return false
        return saturation(color.r, color.g, color.b) < 0.18
    }
}
