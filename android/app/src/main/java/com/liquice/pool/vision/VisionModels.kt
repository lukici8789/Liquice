package com.liquice.pool.vision

data class Point(val x: Double, val y: Double)

data class Rgb(val r: Double, val g: Double, val b: Double)

data class RawBall(
    val x: Double,
    val y: Double,
    val radius: Double,
    val confidence: Double,
    val luma: Double,
    val saturation: Double,
    val color: Rgb,
)

data class AimEstimate(
    val dirX: Double,
    val dirY: Double,
    val confidence: Double,
    val samples: Int,
    val source: Source,
) {
    enum class Source { SHAFT, AIM_LINE }
}

enum class TrackRole { CUE, OBJECT }
enum class Freshness { FRESH, MISSING, STALE }

data class Measurement(
    val x: Double,
    val y: Double,
    val radius: Double,
    val confidence: Double,
    val luma: Double,
    val role: TrackRole,
)

data class Track(
    val id: Int,
    val x: Double,
    val y: Double,
    val radius: Double,
    val confidence: Double,
    val luma: Double,
    val role: TrackRole,
    val lastSeenTs: Long,
    val freshness: Freshness,
    val frameId: Long,
)

data class TrackerState(val nextId: Int, val tracks: List<Track>)

data class ShotGeometry(
    val cuePath: List<Point>,
    val objectPath: List<Point>?,
    val contact: Point?,
    val bounces: Int,
    val pocketed: Pocketed?,
) {
    enum class Pocketed { CUE, OBJECT }
}

data class HeldShot(
    val geometry: ShotGeometry,
    val at: Long,
    val frameId: Long,
    val confidence: Double,
)

enum class PredictionReason {
    OK,
    NO_CALIBRATION,
    INVALID_CALIBRATION,
    NO_FRAME,
    BALL_NOT_DETECTED,
    CUE_DIRECTION_UNAVAILABLE,
    LOW_CONFIDENCE,
    INVALID_TRAJECTORY,
    PREDICTION_EXPIRED,
    BRIEFLY_MISSING,
}

data class Prediction(
    val status: Status,
    val reason: PredictionReason,
    val geometry: ShotGeometry?,
    val held: HeldShot?,
    val frameId: Long?,
    val confidence: Double,
) {
    enum class Status { VALID, HELD, HIDDEN }
}

data class Homography(val matrix: DoubleArray) {
    init {
        require(matrix.size == 9) { "A homography must contain nine matrix elements." }
    }

    override fun equals(other: Any?): Boolean =
        other is Homography && matrix.contentEquals(other.matrix)

    override fun hashCode(): Int = matrix.contentHashCode()
}

data class HomographyPair(val toTable: Homography, val toScreen: Homography)

data class VisionResult(
    val frameId: Long,
    val captureTimestampMs: Long,
    val processMs: Double,
    val balls: List<RawBall>,
    val cueIndex: Int?,
    val aim: AimEstimate?,
)

const val TABLE_WIDTH = 2.0
const val TABLE_HEIGHT = 1.0
const val POCKET_RADIUS = 0.078
const val HOLD_MS = 140L
const val EXPIRE_MS = 240L
const val FRAME_STALE_MS = 280L
const val MIN_CUE_CONFIDENCE = 0.38

val TABLE_CORNERS = listOf(
    Point(0.0, 0.0),
    Point(TABLE_WIDTH, 0.0),
    Point(TABLE_WIDTH, TABLE_HEIGHT),
    Point(0.0, TABLE_HEIGHT),
)

val DEFAULT_FELT = Rgb(18.0, 92.0, 58.0)

fun defaultPockets(): List<Point> {
    val offset = 0.04
    return listOf(
        Point(offset, offset),
        Point(TABLE_WIDTH / 2.0, 0.02),
        Point(TABLE_WIDTH - offset, offset),
        Point(offset, TABLE_HEIGHT - offset),
        Point(TABLE_WIDTH / 2.0, TABLE_HEIGHT - 0.02),
        Point(TABLE_WIDTH - offset, TABLE_HEIGHT - offset),
    )
}
