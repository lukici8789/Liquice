package com.liquice.pool.vision

import kotlin.math.hypot
import kotlin.math.sqrt

data class TableBall(val x: Double, val y: Double, val radius: Double)

private const val MIN_T = 1e-4
private const val MAX_BOUNCES = 4
private const val MAX_TRAVEL = 6.0

fun reflect(direction: Point, axis: Char) =
    if (axis == 'x') Point(-direction.x, direction.y) else Point(direction.x, -direction.y)

fun rayCircle(origin: Point, direction: Point, center: Point, radius: Double): Double? {
    val fx = origin.x - center.x
    val fy = origin.y - center.y
    val b = 2.0 * (fx * direction.x + fy * direction.y)
    val c = fx * fx + fy * fy - radius * radius
    val discriminant = b * b - 4.0 * c
    if (discriminant < 0.0) return null
    val root = sqrt(discriminant)
    val t1 = (-b - root) / 2.0
    val t2 = (-b + root) / 2.0
    return when {
        t1 > MIN_T -> t1
        t2 > MIN_T -> t2
        else -> null
    }
}

private data class CushionHit(val t: Double, val axis: Char)

private fun cushionTime(position: Point, direction: Point, radius: Double): CushionHit? {
    val insetL = radius
    val insetR = TABLE_WIDTH - radius
    val insetB = radius
    val insetT = TABLE_HEIGHT - radius
    var best: CushionHit? = null
    fun consider(t: Double, axis: Char) {
        if (t > MIN_T && (best == null || t < best!!.t)) best = CushionHit(t, axis)
    }
    if (direction.x > 1e-8) consider((insetR - position.x) / direction.x, 'x')
    else if (direction.x < -1e-8) consider((insetL - position.x) / direction.x, 'x')
    if (direction.y > 1e-8) consider((insetT - position.y) / direction.y, 'y')
    else if (direction.y < -1e-8) consider((insetB - position.y) / direction.y, 'y')
    return best
}

private data class Trace(
    val points: List<Point>,
    val bounces: Int,
    val pocketed: Boolean,
    val hitBall: Int?,
    val direction: Point,
)

private fun trace(
    origin: Point,
    directionIn: Point,
    radius: Double,
    balls: List<TableBall>,
    pockets: List<Point>,
    allowBalls: Boolean,
): Trace? {
    var direction = normalize(directionIn) ?: return null
    if (!origin.x.isFinite() || !origin.y.isFinite()) return null
    var position = origin.copy()
    val points = mutableListOf(position)
    var bounces = 0
    var traveled = 0.0

    var guard = 0
    while (guard < 16) {
        guard++
        if (traveled >= MAX_TRAVEL) break
        val cushion = cushionTime(position, direction, radius)
        var ballTime = Double.POSITIVE_INFINITY
        var ballIndex = -1
        if (allowBalls) {
            balls.forEachIndexed { index, ball ->
                val hit = rayCircle(position, direction, Point(ball.x, ball.y), radius + ball.radius)
                if (hit != null && hit < ballTime) {
                    ballTime = hit
                    ballIndex = index
                }
            }
        }
        var pocketTime = Double.POSITIVE_INFINITY
        pockets.forEach { pocket ->
            val hit = rayCircle(position, direction, pocket, POCKET_RADIUS)
            if (hit != null && hit < pocketTime) pocketTime = hit
        }
        val cushionDistance = cushion?.t ?: Double.POSITIVE_INFINITY
        val limit = MAX_TRAVEL - traveled
        val distance = minOf(cushionDistance, ballTime, pocketTime, limit)
        if (!distance.isFinite() || distance <= MIN_T) break

        val hitPocket = pocketTime <= cushionDistance && pocketTime <= ballTime && pocketTime <= limit
        val hitBall = allowBalls && ballTime <= cushionDistance && ballTime < pocketTime && ballTime <= limit
        val hitCushion = !hitPocket && !hitBall && cushion != null && cushionDistance <= limit
        position = Point(position.x + direction.x * distance, position.y + direction.y * distance)
        traveled += distance
        points += position
        if (hitPocket) return Trace(points, bounces, true, null, direction)
        if (hitBall) return Trace(points, bounces, false, ballIndex, direction)
        if (!hitCushion || cushion == null) return Trace(points, bounces, false, null, direction)
        direction = reflect(direction, cushion.axis)
        bounces++
        position = Point(position.x + direction.x * 1e-4, position.y + direction.y * 1e-4)
        if (bounces > MAX_BOUNCES) return Trace(points, bounces, false, null, direction)
    }
    return Trace(points, bounces, false, null, direction)
}

private fun finitePath(points: List<Point>) =
    points.size >= 2 && points.all { it.x.isFinite() && it.y.isFinite() }

fun predictShot(
    cue: TableBall,
    direction: Point,
    objects: List<TableBall>,
    pockets: List<Point>,
): ShotGeometry? {
    val first = trace(cue.toPoint(), direction, cue.radius, objects, pockets, allowBalls = true)
        ?: return null
    if (!finitePath(first.points)) return null
    val hitBallIndex = first.hitBall
    if (hitBallIndex == null) {
        return ShotGeometry(
            cuePath = first.points,
            objectPath = null,
            contact = null,
            bounces = first.bounces,
            pocketed = if (first.pocketed) ShotGeometry.Pocketed.CUE else null,
        )
    }

    val ball = objects[hitBallIndex]
    val cueAt = first.points.last()
    val normal = normalize(Point(ball.x - cueAt.x, ball.y - cueAt.y))
    val approach = first.direction
    if (normal == null || approach.x * normal.x + approach.y * normal.y <= 0.02) {
        return ShotGeometry(
            first.points, null, Point(ball.x, ball.y), first.bounces, null,
        )
    }
    val dot = approach.x * normal.x + approach.y * normal.y
    val cueOut = Point(approach.x - normal.x * dot, approach.y - normal.y * dot)
    val cueOutLength = hypot(cueOut.x, cueOut.y)
    var cuePath = first.points
    var extraBounces = 0
    if (cueOutLength > 0.08) {
        val rest = trace(cueAt, cueOut, cue.radius, emptyList(), pockets, allowBalls = false)
        if (rest != null && rest.points.size > 1) {
            cuePath = first.points + rest.points.drop(1)
            extraBounces = rest.bounces
        }
    }
    val objectTrace = trace(ball.toPoint(), normal, ball.radius, emptyList(), pockets, allowBalls = false)
    return ShotGeometry(
        cuePath = cuePath,
        objectPath = objectTrace?.points?.takeIf(::finitePath),
        contact = Point(ball.x, ball.y),
        bounces = first.bounces + extraBounces + (objectTrace?.bounces ?: 0),
        pocketed = if (objectTrace?.pocketed == true) ShotGeometry.Pocketed.OBJECT else null,
    )
}

private fun TableBall.toPoint() = Point(x, y)
