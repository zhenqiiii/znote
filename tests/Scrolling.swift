import AppKit

@main struct ScrollingTests {
    static func wheel(_ unit: CGScrollEventUnit = .line, horizontal: Int32 = 0,
                      flags: CGEventFlags = [], momentum: Int64 = 0) -> NSEvent {
        let event = CGEvent(scrollWheelEvent2Source: nil, units: unit, wheelCount: 2,
                            wheel1: 3, wheel2: horizontal, wheel3: 0)!
        event.flags = flags
        event.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentum)
        return NSEvent(cgEvent: event)!
    }

    static func main() {
        assert(WheelMotion.accepts(wheel(), reduceMotion: false))
        assert(!WheelMotion.accepts(wheel(), reduceMotion: true))
        for event in [wheel(.pixel), wheel(horizontal: 2), wheel(momentum: 2),
                      wheel(flags: .maskShift), wheel(flags: .maskCommand), wheel(flags: .maskControl)] {
            assert(!WheelMotion.accepts(event, reduceMotion: false))
        }

        for hz in [60, 90, 120, 180] {
            var motion = WheelMotion()
            motion.add(lines: 3, at: 0)
            let frames = (1...hz / 5).map { motion.advance(to: Double($0) / Double(hz)) }
            assert(frames.first! > 0 && frames.allSatisfy { (0...24).contains($0) })
            assert(frames.reduce(0, +) == 120 && motion.isEmpty)
            assert(motion.advance(to: 1) == 0)
        }

        // Overlapping notches, including input before a queued frame is shown.
        var motion = WheelMotion()
        motion.add(lines: -3, at: 0)
        let first = motion.advance(to: 0.020)
        motion.add(lines: -3, at: 0.018)
        let middle = motion.advance(to: 0.085)
        motion.add(lines: -3, at: 0.090)
        let last = motion.advance(to: 0.240)
        assert(first + middle + last == -360 && motion.isEmpty)

        motion.add(lines: 3, at: 1)
        let distance = motion.advance(to: 1.060)
        motion.add(lines: -3, at: 1.066)
        let reversed = motion.advance(to: 1.080)
        assert(reversed < 0)
        assert(distance + reversed + motion.advance(to: 1.200) == 0)
        motion.add(lines: -10, at: 2)
        _ = motion.advance(to: 2.010)
        motion.add(lines: 1, at: 2.020)
        assert(motion.advance(to: 2.030) > 0)
        print("PASS: mouse wheel distance, refresh rates, fast input, reversal and native gesture handling")
    }
}
