import AppKit

// Each notch keeps its own deadline. A second notch adds distance without
// restarting the first one.
struct WheelMotion {
    private static let duration = 0.120
    private var steps: [(start: TimeInterval, points: Double)] = []
    private var pending = 0.0
    var isEmpty: Bool { steps.isEmpty }

    static func accepts(_ event: NSEvent, reduceMotion: @autoclosure () -> Bool) -> Bool {
        !event.hasPreciseScrollingDeltas &&
            event.phase.isEmpty && event.momentumPhase.isEmpty &&
            event.scrollingDeltaY != 0 && event.scrollingDeltaX == 0 &&
            event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift]) && !reduceMotion()
    }

    mutating func add(lines: Double, at time: TimeInterval) {
        // WKWebView moves 40 points per wheel line independent of page zoom.
        var points = lines * 40
        if let previous = steps.last, previous.points.sign != lines.sign {
            // Subtract the untravelled part of the last notch on reversal.
            // Even after a fast spin, never continue in the old direction.
            let net = points + pending
            if net == 0 || net.sign == points.sign { points = net }
            self = WheelMotion()
        }
        if points == 0 { return }
        steps.append((time, points))
        pending += points
    }

    mutating func advance(to time: TimeInterval) -> Int32 {
        steps.removeAll { time - $0.start >= Self.duration }
        let remaining = steps.reduce(0.0) { total, step in
            // Start moving immediately and ease out to zero velocity.
            let t = max(0, (time - step.start) / Self.duration)
            return total + step.points * (1 - t) * (1 - t * t)
        }
        let points = Int32(clamping: Int((pending - remaining).rounded()))
        pending -= Double(points)
        return points
    }
}
