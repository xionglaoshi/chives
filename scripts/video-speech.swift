import Speech
import AVFoundation

@main struct VideoSpeech {
    static func main() async throws {
        guard #available(macOS 26.0, *), SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.installedLocales.first(where: { $0.identifier == "zh_CN" || $0.identifier == "zh-CN" })
        else { exit(2) }
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
        guard file.length > 0, Double(file.length)/file.fileFormat.sampleRate < 3601 else { exit(3) }
        let speech = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        let analyzer = SpeechAnalyzer(modules: [speech])
        async let finish: Void = analyzer.start(inputAudioFile: file, finishAfterFile: true)
        var rows = [[String: Any]]()
        for try await result in speech.results {
            rows.append(["start": result.range.start.seconds * 1000, "end": result.range.end.seconds * 1000, "text": String(result.text.characters)])
        }
        try await finish
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: rows))
    }
}
