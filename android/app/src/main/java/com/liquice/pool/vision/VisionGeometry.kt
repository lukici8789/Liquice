package com.liquice.pool.vision

import kotlin.math.abs
import kotlin.math.hypot

fun colorDistance(a: Rgb, b: Rgb): Double =
    hypot(hypot(a.r - b.r, a.g - b.g), a.b - b.b)

fun luma(r: Double, g: Double, b: Double): Double = 0.2126 * r + 0.7152 * g + 0.0722 * b

fun saturation(r: Double, g: Double, b: Double): Double {
    val max = maxOf(r, g, b)
    if (max <= 0.0) return 0.0
    return (max - minOf(r, g, b)) / max
}

fun normalize(point: Point): Point? {
    val length = hypot(point.x, point.y)
    if (length < 1e-8) return null
    return Point(point.x / length, point.y / length)
}

fun polygonArea(points: List<Point>): Double {
    var area = 0.0
    for (index in points.indices) {
        val current = points[index]
        val next = points[(index + 1) % points.size]
        area += current.x * next.y - next.x * current.y
    }
    return area / 2.0
}

private fun cross(ax: Double, ay: Double, bx: Double, by: Double): Double = ax * by - ay * bx

private fun properIntersect(a: Point, b: Point, c: Point, d: Point): Boolean {
    val d1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y)
    val d2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y)
    val d3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y)
    val d4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y)
    return d1 * d2 < 0 && d3 * d4 < 0
}

fun isValidQuad(corners: List<Point>): Boolean {
    if (corners.size != 4) return false
    if (properIntersect(corners[0], corners[1], corners[2], corners[3])) return false
    if (properIntersect(corners[1], corners[2], corners[3], corners[0])) return false
    return abs(polygonArea(corners)) >= 0.02
}

private fun solveLinear(coefficients: List<DoubleArray>, values: DoubleArray): DoubleArray? {
    val size = values.size
    val matrix = Array(size) { row ->
        DoubleArray(size + 1).also {
            coefficients[row].copyInto(it)
            it[size] = values[row]
        }
    }
    for (column in 0 until size) {
        var pivot = column
        for (row in column + 1 until size) {
            if (abs(matrix[row][column]) > abs(matrix[pivot][column])) pivot = row
        }
        if (abs(matrix[pivot][column]) < 1e-12) return null
        if (pivot != column) {
            val temp = matrix[column]
            matrix[column] = matrix[pivot]
            matrix[pivot] = temp
        }
        val divisor = matrix[column][column]
        for (index in column..size) matrix[column][index] /= divisor
        for (row in 0 until size) {
            if (row == column) continue
            val factor = matrix[row][column]
            if (factor == 0.0) continue
            for (index in column..size) matrix[row][index] -= factor * matrix[column][index]
        }
    }
    return DoubleArray(size) { matrix[it][size] }
}

fun solveHomography(source: List<Point>, destination: List<Point>): Homography? {
    if (source.size != 4 || destination.size != 4) return null
    val coefficients = ArrayList<DoubleArray>(8)
    val values = DoubleArray(8)
    for (index in 0 until 4) {
        val x = source[index].x
        val y = source[index].y
        val u = destination[index].x
        val v = destination[index].y
        coefficients += doubleArrayOf(x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y)
        values[index * 2] = u
        coefficients += doubleArrayOf(0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y)
        values[index * 2 + 1] = v
    }
    val solved = solveLinear(coefficients, values) ?: return null
    if (solved.any { !it.isFinite() }) return null
    return Homography(solved + 1.0)
}

fun invertHomography(homography: Homography): Homography? {
    val m = homography.matrix
    val a = m[0]
    val b = m[1]
    val c = m[2]
    val d = m[3]
    val e = m[4]
    val f = m[5]
    val g = m[6]
    val h = m[7]
    val i = m[8]
    val cofactors = doubleArrayOf(
        e * i - f * h,
        -(d * i - f * g),
        d * h - e * g,
        -(b * i - c * h),
        a * i - c * g,
        -(a * h - b * g),
        b * f - c * e,
        -(a * f - c * d),
        a * e - b * d,
    )
    val determinant = a * cofactors[0] + b * cofactors[1] + c * cofactors[2]
    if (abs(determinant) < 1e-12) return null
    val inverse = doubleArrayOf(
        cofactors[0], cofactors[3], cofactors[6],
        cofactors[1], cofactors[4], cofactors[7],
        cofactors[2], cofactors[5], cofactors[8],
    )
    val scale = 1.0 / determinant
    for (index in inverse.indices) inverse[index] *= scale
    val normalizeBy = inverse[8]
    if (abs(normalizeBy) > 1e-12) {
        for (index in inverse.indices) inverse[index] /= normalizeBy
    }
    return Homography(inverse)
}

fun applyHomography(homography: Homography, point: Point): Point {
    val m = homography.matrix
    val w = m[6] * point.x + m[7] * point.y + m[8]
    if (abs(w) < 1e-12) return Point(Double.NaN, Double.NaN)
    return Point(
        (m[0] * point.x + m[1] * point.y + m[2]) / w,
        (m[3] * point.x + m[4] * point.y + m[5]) / w,
    )
}

fun homographyFromQuad(corners: List<Point>): HomographyPair? {
    val toTable = solveHomography(corners, TABLE_CORNERS) ?: return null
    val toScreen = invertHomography(toTable) ?: return null
    return HomographyPair(toTable, toScreen)
}
