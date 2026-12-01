package com.liquice.pool.vision

import kotlin.math.hypot

data class FrameStamp(val id: Long, val timestamp: Long)

data class ResolveInput(
    val now: Long,
    val calibrated: Boolean,
    val quadValid: Boolean,
    val frame: FrameStamp?,
    val tracks: List<Track>,
    val aim: AimEstimate?,
    val pockets: List<Point>,
    val previous: HeldShot?,
)

private fun hidden(reason: PredictionReason, frameId: Long? = null) =
    Prediction(Prediction.Status.HIDDEN, reason, null, null, frameId, 0.0)

private fun holdOr(previous: HeldShot?, now: Long, reason: PredictionReason, frameId: Long?): Prediction {
    if (previous != null && now >= previous.at && now - previous.at > EXPIRE_MS) {
        return hidden(PredictionReason.PREDICTION_EXPIRED, frameId)
    }
    if (previous != null && now >= previous.at && now - previous.at <= EXPIRE_MS) {
        return Prediction(
            Prediction.Status.HELD,
            PredictionReason.BRIEFLY_MISSING,
            previous.geometry,
            previous,
            previous.frameId,
            previous.confidence,
        )
    }
    return hidden(reason, frameId)
}

private fun geometryOk(geometry: ShotGeometry): Boolean =
    geometry.cuePath.size >= 2 && geometry.cuePath.all {
        it.x.isFinite() && it.y.isFinite() && kotlin.math.abs(it.x) <= 8 && kotlin.math.abs(it.y) <= 8
    }

fun resolvePrediction(input: ResolveInput): Prediction {
    val frame = input.frame
    val previous = input.previous
    if (!input.calibrated) return hidden(PredictionReason.NO_CALIBRATION)
    if (!input.quadValid) return hidden(PredictionReason.INVALID_CALIBRATION)
    val frameFresh = frame != null && input.now >= frame.timestamp &&
        input.now - frame.timestamp <= FRAME_STALE_MS
    if (!frameFresh) return holdOr(previous, input.now, PredictionReason.NO_FRAME, frame?.id)
    val freshFrame = checkNotNull(frame)
    val cue = input.tracks.firstOrNull {
        it.role == TrackRole.CUE && it.freshness == Freshness.FRESH
    } ?: return holdOr(previous, input.now, PredictionReason.BALL_NOT_DETECTED, freshFrame.id)
    if (cue.confidence < MIN_CUE_CONFIDENCE) {
        return holdOr(previous, input.now, PredictionReason.LOW_CONFIDENCE, freshFrame.id)
    }
    val aim = input.aim
    if (aim == null || aim.confidence < 0.15 ||
        !aim.dirX.isFinite() || !aim.dirY.isFinite() || hypot(aim.dirX, aim.dirY) < 0.5
    ) {
        return holdOr(previous, input.now, PredictionReason.CUE_DIRECTION_UNAVAILABLE, freshFrame.id)
    }
    val objects = input.tracks.filter {
        it.role == TrackRole.OBJECT && it.freshness == Freshness.FRESH
    }.map { TableBall(it.x, it.y, it.radius) }
    val geometry = predictShot(
        TableBall(cue.x, cue.y, cue.radius),
        Point(aim.dirX, aim.dirY),
        objects,
        input.pockets,
    )
    if (geometry == null || !geometryOk(geometry)) {
        return holdOr(previous, input.now, PredictionReason.INVALID_TRAJECTORY, freshFrame.id)
    }
    val held = HeldShot(geometry, freshFrame.timestamp, freshFrame.id, minOf(cue.confidence, aim.confidence))
    return Prediction(Prediction.Status.VALID, PredictionReason.OK, geometry, held, freshFrame.id, held.confidence)
}

fun shouldDrawLine(prediction: Prediction): Boolean =
    prediction.status != Prediction.Status.HIDDEN &&
        (prediction.geometry?.cuePath?.size ?: 0) >= 2

fun aimToTable(cueCss: Point, aim: AimEstimate, toTable: Homography): Point? {
    val ahead = Point(cueCss.x + aim.dirX * 48, cueCss.y + aim.dirY * 48)
    val a = applyHomography(toTable, cueCss)
    val b = applyHomography(toTable, ahead)
    if (!a.x.isFinite() || !b.x.isFinite()) return null
    val dx = b.x - a.x
    val dy = b.y - a.y
    val length = hypot(dx, dy)
    if (length < 1e-6) return null
    return Point(dx / length, dy / length)
}

fun radiusToTable(cueCss: Point, radiusCss: Double, toTable: Homography): Double {
    val a = applyHomography(toTable, cueCss)
    val bx = applyHomography(toTable, Point(cueCss.x + radiusCss, cueCss.y))
    val by = applyHomography(toTable, Point(cueCss.x, cueCss.y + radiusCss))
    if (!a.x.isFinite() || !bx.x.isFinite() || !by.x.isFinite()) return 0.03
    val radius = (hypot(bx.x - a.x, bx.y - a.y) + hypot(by.x - a.x, by.y - a.y)) / 2
    if (!radius.isFinite()) return 0.03
    return radius.coerceIn(0.018, 0.12)
}

fun isNewerFrame(frameId: Long, lastApplied: Long) = frameId >= lastApplied
