package com.liquice.pool.vision

import kotlin.math.hypot

fun emptyTracker() = TrackerState(nextId = 1, tracks = emptyList())

private fun freshnessFor(age: Long, holdMs: Long): Freshness =
    if (age < holdMs) Freshness.MISSING else Freshness.STALE

fun stepTracker(
    previous: TrackerState,
    measurements: List<Measurement>,
    now: Long,
    frameId: Long,
    holdMs: Long = HOLD_MS,
    expireMs: Long = EXPIRE_MS,
): TrackerState {
    val tracks = previous.tracks.map { it.copy() }.toMutableList()
    val used = mutableSetOf<Int>()
    val matchedMeasurements = mutableSetOf<Int>()
    data class Pairing(val trackIndex: Int, val measurementIndex: Int, val distance: Double)

    val pairs = buildList {
        tracks.forEachIndexed trackLoop@{ trackIndex, track ->
            measurements.forEachIndexed measurementLoop@{ measurementIndex, measurement ->
                if (track.role != measurement.role) return@measurementLoop
                val distance = hypot(track.x - measurement.x, track.y - measurement.y)
                if (distance <= 0.18) add(Pairing(trackIndex, measurementIndex, distance))
            }
        }
    }.sortedBy { it.distance }

    for (pair in pairs) {
        if (pair.trackIndex in used || pair.measurementIndex in matchedMeasurements) continue
        used += pair.trackIndex
        matchedMeasurements += pair.measurementIndex
        val measurement = measurements[pair.measurementIndex]
        val track = tracks[pair.trackIndex]
        tracks[pair.trackIndex] = track.copy(
            x = track.x * 0.25 + measurement.x * 0.75,
            y = track.y * 0.25 + measurement.y * 0.75,
            radius = measurement.radius,
            confidence = measurement.confidence,
            luma = measurement.luma,
            lastSeenTs = now,
            freshness = Freshness.FRESH,
            frameId = frameId,
        )
    }

    var nextId = previous.nextId
    measurements.forEachIndexed { index, measurement ->
        if (index in matchedMeasurements) return@forEachIndexed
        tracks += Track(
            id = nextId++,
            x = measurement.x,
            y = measurement.y,
            radius = measurement.radius,
            confidence = measurement.confidence,
            luma = measurement.luma,
            role = measurement.role,
            lastSeenTs = now,
            freshness = Freshness.FRESH,
            frameId = frameId,
        )
    }

    val previousIds = previous.tracks.mapTo(mutableSetOf()) { it.id }
    val kept = tracks.mapIndexedNotNull { trackIndex, track ->
        if (trackIndex in used || track.id !in previousIds) {
            track.takeIf { it.freshness == Freshness.FRESH }
        } else {
            val age = now - track.lastSeenTs
            if (age >= expireMs) null else track.copy(freshness = freshnessFor(age, holdMs))
        }
    }
    return TrackerState(nextId, kept)
}

fun freshTracks(tracks: List<Track>) = tracks.filter { it.freshness == Freshness.FRESH }
