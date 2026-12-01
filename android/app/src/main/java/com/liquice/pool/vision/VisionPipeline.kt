package com.liquice.pool.vision

data class VisionConfiguration(
    val normalizedCorners: List<Point>,
    val felt: Rgb,
    val pockets: List<Point>,
)

data class VisionPipelineResult(
    val vision: VisionResult,
    val tracker: TrackerState,
    val prediction: Prediction,
    val screenGeometry: ShotGeometry?,
)

class VisionPipeline(configuration: VisionConfiguration) {
    private val engine = PixelVisionEngine()
    private var configuration = configuration
    private var tracker = emptyTracker()
    private var held: HeldShot? = null
    private var lastFrameId = -1L

    fun configure(configuration: VisionConfiguration) {
        if (this.configuration == configuration) return
        this.configuration = configuration
        tracker = emptyTracker()
        held = null
    }

    fun process(
        frameId: Long,
        captureTimestampMs: Long,
        frame: PixelFrame,
    ): VisionPipelineResult? {
        if (frameId <= lastFrameId) return null
        lastFrameId = frameId
        val processingStartedNs = System.nanoTime()

        val corners = configuration.normalizedCorners.map {
            Point(it.x * frame.width, it.y * frame.height)
        }
        val calibrationValid = isValidQuad(configuration.normalizedCorners)
        val homography = if (calibrationValid) homographyFromQuad(corners) else null
        val vision = engine.analyze(
            frameId,
            captureTimestampMs,
            frame,
            corners,
            configuration.felt,
        )
        val measurements = ArrayList<Measurement>(vision.balls.size)
        if (homography != null) {
            vision.balls.forEachIndexed { index, ball ->
                val center = Point(ball.x, ball.y)
                val tableCenter = applyHomography(homography.toTable, center)
                val radius = radiusToTable(center, ball.radius, homography.toTable)
                if (!tableCenter.x.isFinite() || !tableCenter.y.isFinite()) return@forEachIndexed
                measurements += Measurement(
                    tableCenter.x,
                    tableCenter.y,
                    radius,
                    ball.confidence,
                    ball.luma,
                    if (index == vision.cueIndex) TrackRole.CUE else TrackRole.OBJECT,
                )
            }
        }
        tracker = stepTracker(tracker, measurements, captureTimestampMs, frameId)

        val aim = if (vision.cueIndex != null && homography != null) {
            val cue = vision.balls[vision.cueIndex]
            vision.aim?.let { estimate ->
                aimToTable(Point(cue.x, cue.y), estimate, homography.toTable)
                    ?.let { AimEstimate(it.x, it.y, estimate.confidence, estimate.samples, estimate.source) }
            }
        } else {
            null
        }
        val prediction = resolvePrediction(
            ResolveInput(
                now = captureTimestampMs + (System.nanoTime() - processingStartedNs) / 1_000_000L,
                calibrated = calibrationValid,
                quadValid = homography != null,
                frame = FrameStamp(frameId, captureTimestampMs),
                tracks = tracker.tracks,
                aim = aim,
                pockets = configuration.pockets,
                previous = held,
            ),
        )
        held = prediction.held
        val screenGeometry = prediction.geometry?.let { geometry ->
            val toScreen = homography?.toScreen ?: return@let null
            fun map(points: List<Point>?) = points?.map { applyHomography(toScreen, it) }
            val cuePath = map(geometry.cuePath) ?: return@let null
            val objectPath = map(geometry.objectPath)
            val contact = geometry.contact?.let { applyHomography(toScreen, it) }
            if ((cuePath + objectPath.orEmpty() + listOfNotNull(contact)).any {
                    !it.x.isFinite() || !it.y.isFinite()
                }
            ) {
                null
            } else {
                geometry.copy(cuePath = cuePath, objectPath = objectPath, contact = contact)
            }
        }
        val pipelineProcessMs = (System.nanoTime() - processingStartedNs) / 1_000_000.0
        return VisionPipelineResult(vision.copy(processMs = pipelineProcessMs), tracker, prediction, screenGeometry)
    }
}
