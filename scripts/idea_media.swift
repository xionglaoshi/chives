// On-device only. No speech asset installation, external URLs or user credentials.
import Foundation
import AVFoundation
import Speech
import Vision
import ImageIO

struct Segment: Codable {
    let at: Double
    let until: Double
    let kind: String
    let text: String
}
struct Output: Codable {
    var segments: [Segment] = []
    var warnings: [String] = []
}

func readFrame(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.recognitionLevel = .accurate
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
}

func transcribe(_ url: URL, offset: Double) async throws -> [Segment] {
    guard let locale = await SpeechTranscriber.installedLocales.first(where: { $0.identifier == "zh_CN" })
        else { throw NSError(domain:"MissingSpeech",code:1) }
    let speech = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    let analyzer = SpeechAnalyzer(modules:[speech])
    let task = Task { () throws -> [Segment] in
        var results = [Segment]()
        for try await result in speech.results where result.isFinal {
            results.append(Segment(at:offset+result.range.start.seconds, until:offset+result.range.end.seconds,
                                   kind:"语音",text:String(result.text.characters)))
        }
        return results
    }
    defer { task.cancel() }
    let file = try AVAudioFile(forReading:url)
    if let last = try await analyzer.analyzeSequence(from:file) {
        try await analyzer.finalizeAndFinish(through:last)
    } else { await analyzer.cancelAndFinishNow() }
    return try await task.value
}

// Some edited AAC tracks yield an exported M4A whose final packet fails with
// eofErr. Decode the selected range directly, without an intermediate AAC file.
func decodeRange(_ asset: AVAsset, _ range: CMTimeRange, _ destination: URL) async throws {
    let failure = NSError(domain:"LocalPCM",code:1)
    guard let track = try await asset.loadTracks(withMediaType:.audio).first,
          let format = AVAudioFormat(commonFormat:.pcmFormatInt16, sampleRate:16000,
                                     channels:1, interleaved:true) else {throw failure}
    let reader = try AVAssetReader(asset:asset)
    reader.timeRange = range
    let output = AVAssetReaderTrackOutput(track:track,outputSettings:format.settings)
    guard reader.canAdd(output) else {throw failure}
    reader.add(output)
    guard reader.startReading() else {throw failure}
    defer { if reader.status == .reading {reader.cancelReading()} }
    let file = try AVAudioFile(forWriting:destination,settings:format.settings,
                               commonFormat:.pcmFormatInt16,interleaved:true)
    while let sample = output.copyNextSampleBuffer() {
        let n = CMSampleBufferGetNumSamples(sample)
        guard n > 0, n <= 16000*600, let block = CMSampleBufferGetDataBuffer(sample),
              CMBlockBufferGetDataLength(block) == n*2,
              let buf = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(n)),
              let data = buf.int16ChannelData else {throw failure}
        buf.frameLength = AVAudioFrameCount(n)
        guard CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:n*2,destination:data[0]) == noErr else {throw failure}
        try file.write(from:buf)
    }
    guard reader.status == .completed, file.length > 0 else {throw failure}
}

func analyze() async throws -> Output {
    var output = Output()
    let args = CommandLine.arguments
    let url = URL(fileURLWithPath:args[1])
    if args[2] == "image" {
        guard let source = CGImageSourceCreateWithURL(url as CFURL,nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source,0,[
                kCGImageSourceCreateThumbnailFromImageAlways:true,
                kCGImageSourceCreateThumbnailWithTransform:true,
                kCGImageSourceThumbnailMaxPixelSize:2200
              ] as CFDictionary) else {throw NSError(domain:"Image",code:1)}
        let text = try readFrame(image)
        if !text.isEmpty {output.segments.append(Segment(at:0,until:0,kind:"截图",text:text))}
        return output
    }
    let asset = AVURLAsset(url:url)
    let duration = try await asset.load(.duration).seconds
    let start = Double(args[3]) ?? 0
    let end = min(Double(args[4]) ?? duration,duration)
    guard duration.isFinite, end>start, start>=0, end-start<=600 else {
        output.warnings.append("请在媒体时长内选择最多 600 秒的片段。")
        return output
    }
    if try await !asset.loadTracks(withMediaType:.audio).isEmpty {
        do {
            let audio = url.deletingLastPathComponent().appendingPathComponent("speech.m4a")
            guard let export = AVAssetExportSession(asset:asset,presetName:AVAssetExportPresetAppleM4A)
                else {throw NSError(domain:"Audio",code:1)}
            export.timeRange = CMTimeRange(start:CMTime(seconds:start,preferredTimescale:600),
                                           end:CMTime(seconds:end,preferredTimescale:600))
            let lines: [Segment]
            do {
                try await export.export(to:audio,as:.m4a)
                lines = try await transcribe(audio,offset:start)
            } catch {
                let pcm = audio.deletingLastPathComponent().appendingPathComponent("segment.wav")
                try await decodeRange(asset,export.timeRange,pcm)
                lines = try await transcribe(pcm,offset:start)
                output.warnings.append("音轨已改用本机解码，剪辑处的时间可能有偏差，请回听核对。")
            }
            output.segments += lines
            if lines.isEmpty {output.warnings.append("没有识别到中文语音。")}
        } catch {output.warnings.append("语音未能转写，请核对本机中文语音模型或补充字幕。")}
    } else {output.warnings.append("没有音轨。")}
    if try await !asset.loadTracks(withMediaType:.video).isEmpty {
        let frames = AVAssetImageGenerator(asset:asset)
        frames.appliesPreferredTrackTransform = true
        frames.maximumSize = CGSize(width:1600,height:1600)
        frames.requestedTimeToleranceBefore = .zero
        frames.requestedTimeToleranceAfter = .zero
        var previous = ""
        var missed = 0
        for time in stride(from:start,to:end,by:max(2,(end-start)/60)) {
            do {
                let frame = try await frames.image(at:CMTime(seconds:time,preferredTimescale:600))
                let text = try readFrame(frame.image)
                if !text.isEmpty && text != previous {
                    output.segments.append(Segment(at:time,until:time,kind:"画面",text:text))
                }
                previous = text
            } catch {missed += 1}
        }
        output.warnings.append("已抽帧读取文字，可能遗漏短暂画面。未读帧数 \(missed)。")
    } else {output.warnings.append("仅依据语音。")}
    output.segments.sort { $0.at < $1.at }
    return output
}
do {
    let output = try await analyze()
    FileHandle.standardOutput.write(try JSONEncoder().encode(output))
} catch {exit(1)}
