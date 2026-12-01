package com.liquice.pool.vision

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.hypot

class NativeVisionTest {
    @Test
    fun homographyMapsCalibrationCornersAndRoundTrips() {
        val corners = listOf(
            Point(10.0, 20.0),
            Point(210.0, 30.0),
            Point(190.0, 130.0),
            Point(20.0, 120.0),
        )
        val pair = homographyFromQuad(corners)
        assertNotNull(pair)
        val calibration = checkNotNull(pair)
        for (index in corners.indices) {
            val mapped = applyHomography(calibration.toTable, corners[index])
            assertEquals(TABLE_CORNERS[index].x, mapped.x, 1e-8)
            assertEquals(TABLE_CORNERS[index].y, mapped.y, 1e-8)
            val restored = applyHomography(calibration.toScreen, mapped)
            assertEquals(corners[index].x, restored.x, 1e-7)
            assertEquals(corners[index].y, restored.y, 1e-7)
        }
    }

    @Test
    fun detectorFindsRealBrightBallInFeltFrame() {
        val width = 120
        val height = 100
        val feltColor = Rgb(18.0, 92.0, 58.0)
        val pixels = IntArray(width * height) { color(feltColor) }
        for (y in 39..61) {
            for (x in 44..66) {
                if (hypot(x - 55.0, y - 50.0) <= 10.0) pixels[y * width + x] = color(Rgb(238.0, 238.0, 238.0))
            }
        }
        val frame = PixelFrame(width, height, pixels)
        val polygon = listOf(
            Point(0.0, 0.0),
            Point(width.toDouble(), 0.0),
            Point(width.toDouble(), height.toDouble()),
            Point(0.0, height.toDouble()),
        )
        val balls = PixelVisionEngine().detectBalls(frame, polygon, feltColor, step = 1)
        assertEquals(1, balls.size)
        assertEquals(55.0, balls[0].x, 1.0)
        assertEquals(50.0, balls[0].y, 1.0)
        assertTrue(balls[0].radius in 7.0..12.0)
        assertEquals(0, PixelVisionEngine().selectCueBall(balls))
    }

    @Test
    fun trackerSmoothsMatchesAndKeepsShortMissesNonFresh() {
        val first = stepTracker(
            emptyTracker(),
            listOf(Measurement(0.4, 0.5, 0.03, 0.9, 220.0, TrackRole.CUE)),
            now = 100,
            frameId = 1,
        )
        val moved = stepTracker(
            first,
            listOf(Measurement(0.44, 0.5, 0.03, 0.8, 215.0, TrackRole.CUE)),
            now = 120,
            frameId = 2,
        )
        assertEquals(1, moved.tracks.size)
        assertEquals(0.43, moved.tracks.single().x, 1e-9)
        val missing = stepTracker(moved, emptyList(), now = 200, frameId = 3)
        assertEquals(Freshness.MISSING, missing.tracks.single().freshness)
        assertTrue(freshTracks(missing.tracks).isEmpty())
        val expired = stepTracker(missing, emptyList(), now = 361, frameId = 4)
        assertTrue(expired.tracks.isEmpty())
    }

    @Test
    fun trajectoryReportsFirstBallContactAndRejectsZeroDirection() {
        val cue = TableBall(0.3, 0.5, 0.05)
        val target = TableBall(1.0, 0.5, 0.05)
        assertNull(predictShot(cue, Point(0.0, 0.0), listOf(target), emptyList()))
        val geometry = predictShot(cue, Point(1.0, 0.0), listOf(target), emptyList())
        assertNotNull(geometry)
        val shot = checkNotNull(geometry)
        assertNotNull(shot.contact)
        assertEquals(1.0, checkNotNull(shot.contact).x, 1e-6)
        assertNotNull(shot.objectPath)
        assertFalse(shot.cuePath.isEmpty())
    }

    @Test
    fun predictionHoldsLastValidShotBrieflyThenExpires() {
        val track = Track(
            id = 1, x = 0.3, y = 0.5, radius = 0.05, confidence = 0.9, luma = 220.0,
            role = TrackRole.CUE, lastSeenTs = 100, freshness = Freshness.FRESH, frameId = 1,
        )
        val aim = AimEstimate(1.0, 0.0, 0.9, 30, AimEstimate.Source.SHAFT)
        val valid = resolvePrediction(
            ResolveInput(
                now = 100, calibrated = true, quadValid = true, frame = FrameStamp(1, 100),
                tracks = listOf(track), aim = aim, pockets = emptyList(), previous = null,
            ),
        )
        assertEquals(Prediction.Status.VALID, valid.status)
        val held = resolvePrediction(
            ResolveInput(
                now = 250, calibrated = true, quadValid = true, frame = null,
                tracks = emptyList(), aim = null, pockets = emptyList(), previous = valid.held,
            ),
        )
        assertEquals(Prediction.Status.HELD, held.status)
        val expired = resolvePrediction(
            ResolveInput(
                now = 341, calibrated = true, quadValid = true, frame = null,
                tracks = emptyList(), aim = null, pockets = emptyList(), previous = valid.held,
            ),
        )
        assertEquals(Prediction.Status.HIDDEN, expired.status)
        assertEquals(PredictionReason.PREDICTION_EXPIRED, expired.reason)
    }

    @Test
    fun nativePipelineProcessesSyntheticFramesAndTracksDetectedBalls() {
        val pipeline = VisionPipeline(
            VisionConfiguration(
                normalizedCorners = listOf(
                    Point(0.0, 0.0),
                    Point(1.0, 0.0),
                    Point(1.0, 1.0),
                    Point(0.0, 1.0),
                ),
                felt = Rgb(18.0, 92.0, 58.0),
                pockets = emptyList(),
            ),
        )

        val first = checkNotNull(pipeline.process(1, 1_000, syntheticTableFrame(70, 185)))
        assertEquals(2, first.vision.balls.size)
        assertNotNull("Synthetic shaft was not found: ${first.vision.balls}", first.vision.aim)
        assertEquals(Prediction.Status.VALID, first.prediction.status)
        assertNotNull(first.prediction.geometry?.contact)
        assertEquals(2, first.tracker.tracks.size)

        val cueId = first.tracker.tracks.single { it.role == TrackRole.CUE }.id
        val moved = checkNotNull(pipeline.process(2, 1_020, syntheticTableFrame(72, 187)))
        assertEquals(2, moved.vision.balls.size)
        assertEquals(cueId, moved.tracker.tracks.single { it.role == TrackRole.CUE }.id)
        assertEquals(2, moved.tracker.tracks.size)
        assertNull(pipeline.process(2, 1_040, syntheticTableFrame(72, 187)))
    }

    private fun syntheticTableFrame(cueX: Int, objectX: Int): PixelFrame {
        val width = 240
        val height = 120
        val feltColor = Rgb(18.0, 92.0, 58.0)
        val pixels = IntArray(width * height) { color(feltColor) }
        fun circle(centerX: Int, centerY: Int, radius: Int, shade: Rgb) {
            for (y in centerY - radius..centerY + radius) {
                for (x in centerX - radius..centerX + radius) {
                    if (hypot(x - centerX.toDouble(), y - centerY.toDouble()) <= radius) {
                        pixels[y * width + x] = color(shade)
                    }
                }
            }
        }
        circle(cueX, 60, 10, Rgb(238.0, 238.0, 238.0))
        circle(objectX, 60, 10, Rgb(220.0, 35.0, 30.0))
        for (x in cueX + 12..cueX + 90) pixels[60 * width + x] = color(Rgb(248.0, 248.0, 248.0))
        return PixelFrame(width, height, pixels)
    }

    private fun color(rgb: Rgb): Int =
        (0xff shl 24) or (rgb.r.toInt() shl 16) or (rgb.g.toInt() shl 8) or rgb.b.toInt()
}
