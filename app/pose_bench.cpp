// Measure one YOLOv8n-Pose inference for every frame received.
#include <net.h>
#include <opencv2/imgcodecs.hpp>
#include <opencv2/imgproc.hpp>
#include <opencv2/videoio.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <deque>
#include <future>
#include <iomanip>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#include <atomic>
#include <condition_variable>
#include <mutex>
#include <thread>
#if defined(__linux__)
#include <sched.h>
#endif
#include "pose_geometry.h"

using Clock = std::chrono::steady_clock;
std::mutex output_mutex;

void pin_cores(int first, int last)
{
#if defined(__linux__)
    cpu_set_t cores;
    CPU_ZERO(&cores);
    for (int core = first; core <= last; ++core) CPU_SET(core, &cores);
    sched_setaffinity(0, sizeof(cores), &cores);
#endif
}

double ms(Clock::time_point start, Clock::time_point end)
{
    return std::chrono::duration<double, std::milli>(end - start).count();
}

struct Joint
{
    float x, y, confidence;
};

float sigmoid(float x)
{
    return 1.f / (1.f + std::exp(-x));
}

bool infer(const ncnn::Net& net, const cv::Mat& frame, int width, int height,
           std::array<Joint, 17>& joints)
{
    const PoseLetterbox transform(frame.cols, frame.rows, width, height);
    const int resized_width = transform.resized_width, resized_height = transform.resized_height;
    const int left = transform.left, top = transform.top;
    ncnn::Mat resized = ncnn::Mat::from_pixels_resize(
        frame.data, ncnn::Mat::PIXEL_BGR2RGB, frame.cols, frame.rows,
        int(frame.step), resized_width, resized_height);
    ncnn::Mat input;
    ncnn::copy_make_border(resized, input, top, height - resized_height - top,
                           left, width - resized_width - left, ncnn::BORDER_CONSTANT, 114.f);
    const float norm[3] = {1.f / 255, 1.f / 255, 1.f / 255};
    input.substract_mean_normalize(nullptr, norm);

    ncnn::Mat scores;
    ncnn::Mat points;
    ncnn::Extractor runner = net.create_extractor();
    if (runner.input("in0", input) || runner.extract("out0", scores) ||
        runner.extract("out1", points) || scores.w != 65 || points.w != 51 ||
        points.h != scores.h)
        throw std::runtime_error("Model outputs do not match the YOLOv8n-Pose graph");

    // A single learner is the target. Decode only the most confident candidate.
    // This benchmark does not apply posture rules.
    int best = -1;
    float best_logit = -1.0986123f; // person confidence >= 0.25
    for (int row = 0; row < scores.h; ++row)
    {
        const float logit = scores.row(row)[64];
        if (logit > best_logit)
        {
            best = row;
            best_logit = logit;
        }
    }
    if (best < 0)
        return false;

    int offset = 0;
    for (int stride : {8, 16, 32})
    {
        const int grid_width = width / stride;
        const int grid_size = grid_width * (height / stride);
        if (best < offset + grid_size)
        {
            const int index = best - offset;
            const float* row = points.row(best);
            for (unsigned int i = 0; i < joints.size(); ++i)
            {
                const auto original = transform.to_image(
                    (index % grid_width + row[3 * i] * 2) * stride,
                    (index / grid_width + row[3 * i + 1] * 2) * stride);
                joints[i] = {original.first, original.second, sigmoid(row[3 * i + 2])};
            }
            return true;
        }
        offset += grid_size;
    }
    throw std::runtime_error("Unexpected feature grid");
}

void draw_pose(cv::Mat& frame, const std::array<Joint, 17>& joints)
{
    // COCO keypoint order. Only draw connections between visible joints.
    const int bones[][2] = {
        {0,1}, {0,2}, {1,3}, {2,4}, {5,6}, {5,7}, {7,9}, {6,8}, {8,10},
        {5,11}, {6,12}, {11,12}, {11,13}, {13,15}, {12,14}, {14,16},
    };
    const auto visible = [&](int index) {
        const auto& point = joints[index];
        return point.confidence >= 0.3f && point.x >= 0 && point.x < frame.cols &&
               point.y >= 0 && point.y < frame.rows;
    };
    const auto pixel = [&](int index) {
        return cv::Point(cvRound(joints[index].x), cvRound(joints[index].y));
    };
    const int line_width = std::max(2, cvRound(frame.cols / 320.f));
    const int radius = std::max(3, cvRound(frame.cols / 160.f));
    for (const auto& bone : bones)
        if (visible(bone[0]) && visible(bone[1]))
            cv::line(frame, pixel(bone[0]), pixel(bone[1]), cv::Scalar(82, 239, 107), line_width, cv::LINE_AA);
    for (int i = 0; i < int(joints.size()); ++i)
        if (visible(i))
            cv::circle(frame, pixel(i), radius, cv::Scalar(20, 220, 255), cv::FILLED, cv::LINE_AA);
}

class PreviewEncoder
{
public:
    PreviewEncoder(bool enabled, int quality) : enabled_(enabled), quality_(quality)
    {
        if (enabled_) thread_ = std::thread(&PreviewEncoder::run, this);
    }
    ~PreviewEncoder() { finish(); }
    void submit(cv::Mat frame, const std::array<Joint, 17>& joints, bool found)
    {
        std::lock_guard<std::mutex> guard(mutex_);
        // One pending frame only: slow viewers never build a stale frame queue.
        frame_ = std::move(frame); joints_ = joints; found_ = found; pending_ = true;
        ready_.notify_all();
    }
    void flush()
    {
        if (!enabled_) return;
        std::unique_lock<std::mutex> guard(mutex_);
        ready_.wait(guard, [&] { return !pending_ && !busy_; });
    }
    void finish()
    {
        if (!thread_.joinable()) return;
        { std::lock_guard<std::mutex> guard(mutex_); stopping_ = true; ready_.notify_all(); }
        thread_.join();
    }
    unsigned count() const { return encoded_.load(); }

private:
    static void send(const char* kind, const std::vector<unsigned char>& jpeg)
    {
        std::lock_guard<std::mutex> guard(output_mutex);
        std::cout << kind << ' ' << jpeg.size() << '\n';
        std::cout.write(reinterpret_cast<const char*>(jpeg.data()), jpeg.size());
        std::cout.flush();
    }
    void run()
    {
        pin_cores(0, 3);
        auto last_raw = Clock::now() - std::chrono::seconds(2);
        const std::vector<int> options{cv::IMWRITE_JPEG_QUALITY, quality_};
        for (;;)
        {
            cv::Mat frame;
            std::array<Joint, 17> joints;
            bool found;
            {
                std::unique_lock<std::mutex> guard(mutex_);
                ready_.wait(guard, [&] { return pending_ || stopping_; });
                if (!pending_ && stopping_) return;
                frame = std::move(frame_); joints = joints_; found = found_;
                pending_ = false; busy_ = true;
            }
            // Encode the clean camera original before drawing any skeleton.
            if (ms(last_raw, Clock::now()) >= 1000)
            {
                cv::Mat cloud = frame;
                const float shrink = std::min(1.f, 512.f / std::max(frame.cols, frame.rows));
                if (shrink < 1.f)
                    cv::resize(frame, cloud, cv::Size(cvRound(frame.cols * shrink), cvRound(frame.rows * shrink)), 0, 0, cv::INTER_AREA);
                std::vector<unsigned char> raw;
                cv::imencode(".jpg", cloud, raw, options);
                send("RAWJPEG", raw);
                last_raw = Clock::now();
            }
            if (found) draw_pose(frame, joints);
            std::vector<unsigned char> jpeg;
            cv::imencode(".jpg", frame, jpeg, options);
            send("JPEG", jpeg);
            ++encoded_;
            { std::lock_guard<std::mutex> guard(mutex_); busy_ = false; ready_.notify_all(); }
        }
    }
    bool enabled_, stopping_ = false, pending_ = false, busy_ = false, found_ = false;
    int quality_;
    cv::Mat frame_;
    std::array<Joint, 17> joints_;
    std::atomic<unsigned> encoded_{0};
    std::mutex mutex_;
    std::condition_variable ready_;
    std::thread thread_;
};

int main(int argc, char** argv)
try
{
    if (argc != 8 && argc != 9 && argc != 11 && argc != 12 && argc != 13 && argc != 14)
    {
        std::cerr << "usage: pose_bench model.param model.bin image.jpg|/dev/videoN width height threads frames [workers [capture_width capture_height [jpeg_quality [preview_fps [stream_test]]]]]\n";
        return 2;
    }
    const int width = std::stoi(argv[4]);
    const int height = std::stoi(argv[5]);
    const int threads = std::stoi(argv[6]);
    const int frames = std::stoi(argv[7]);
    const int workers = argc >= 9 ? std::stoi(argv[8]) : 1;
    const int capture_width = argc >= 11 ? std::stoi(argv[9]) : 1280;
    const int capture_height = argc >= 11 ? std::stoi(argv[10]) : 720;
    const int quality = argc >= 12 ? std::stoi(argv[11]) : 85;
    const int preview_fps = argc >= 13 ? std::stoi(argv[12]) : 15;
    const bool streaming = !frames || (argc == 14 && std::stoi(argv[13]) != 0);
    if (width <= 0 || height <= 0 || width % 32 || height % 32 || threads <= 0 || frames < 0)
        throw std::runtime_error("Width and height must be positive multiples of 32");
    if (workers < 1 || workers > 2)
        throw std::runtime_error("Use one or two workers");
    if (capture_width <= 0 || capture_height <= 0 || quality < 50 || quality > 95 || preview_fps < 1 || preview_fps > 30)
        throw std::runtime_error("Invalid capture or preview settings");

    cv::setNumThreads(1);
    pin_cores(4, 5); // MJPEG decoding/inference use A72; preview encoding uses A53.
    std::vector<std::unique_ptr<ncnn::Net>> nets;
    for (int i = 0; i < workers; ++i)
    {
        std::unique_ptr<ncnn::Net> net(new ncnn::Net);
        net->opt.num_threads = threads;
        net->opt.use_vulkan_compute = false;
        if (net->load_param(argv[1]) || net->load_model(argv[2]))
            throw std::runtime_error("Could not load model");
        nets.push_back(std::move(net));
    }

    const std::string source = argv[3];
    const bool camera = source.compare(0, 5, "/dev/") == 0;
    if (!frames && !camera)
        throw std::runtime_error("Live mode requires a camera");
    cv::VideoCapture capture;
    cv::Mat frame;
    if (camera)
    {
        capture.open(source, cv::CAP_V4L2);
        if (!capture.isOpened())
            throw std::runtime_error("Could not open camera");
        capture.set(cv::CAP_PROP_FOURCC, cv::VideoWriter::fourcc('M', 'J', 'P', 'G'));
        capture.set(cv::CAP_PROP_FRAME_WIDTH, capture_width);
        capture.set(cv::CAP_PROP_FRAME_HEIGHT, capture_height);
        capture.set(cv::CAP_PROP_FPS, 60);
        capture.set(cv::CAP_PROP_BUFFERSIZE, 1);
    }
    else
    {
        frame = cv::imread(source);
        if (frame.empty())
            throw std::runtime_error("Could not read test image");
    }

    int detections = 0;
    int shoulders_and_nose = 0;
    auto last_preview = Clock::now() - std::chrono::seconds(2);
    PreviewEncoder encoder(streaming, quality);
    bool metadata_sent = false;
    std::vector<double> processing_times;
    std::vector<float> head_height, head_offset, shoulder_tilt;
    int pose_frames = 0, pose_detected = 0;
    struct Result
    {
        bool found, usable;
        double processing_ms;
        float head_height, head_offset, shoulder_tilt;
        std::array<Joint, 17> joints;
        cv::Mat preview;
    };
    const auto predict = [&](cv::Mat pixels, int worker, bool preview) {
        pin_cores(4 + worker, 4 + worker);
        std::array<Joint, 17> joints{};
        const auto before = Clock::now();
        const bool found = infer(*nets[worker], pixels, width, height, joints);
        const Joint &nose = joints[0], &left = joints[5], &right = joints[6];
        const float span = std::hypot(left.x - right.x, left.y - right.y);
        const PoseLetterbox transform(pixels.cols, pixels.rows, width, height);
        Result result{found, found && joints[0].confidence >= 0.3f &&
                              joints[5].confidence >= 0.3f && joints[6].confidence >= 0.3f &&
                              transform.input_span(left.x - right.x, left.y - right.y) >= 7.5f,
                      ms(before, Clock::now()),
                      ((left.y + right.y) / 2 - nose.y) / std::max(span, 1.f),
                      (nose.x - (left.x + right.x) / 2) / std::max(span, 1.f),
                      (left.y - right.y) / std::max(span, 1.f), joints,
                      preview ? pixels : cv::Mat()};
        return result;
    };
    const auto publish_pose = [&] {
        const auto median = [](std::vector<float>& values) {
            std::sort(values.begin(), values.end());
            return values[values.size() / 2];
        };
        std::lock_guard<std::mutex> guard(output_mutex);
        std::cout << std::fixed << std::setprecision(2)
                  << "{\"frames\":" << pose_frames << ",\"detected\":" << pose_detected
                  << ",\"usable\":" << head_height.size() << ",\"pose\":";
        if (head_height.size() >= 4)
            std::cout << '[' << median(head_height) << ',' << median(head_offset)
                      << ',' << median(shoulder_tilt) << ']';
        else
            std::cout << "null";
        std::cout << '}' << std::endl;
        pose_frames = pose_detected = 0;
        head_height.clear();
        head_offset.clear();
        shoulder_tilt.clear();
    };
    const auto run = [&](int count, bool record) {
        std::deque<std::future<Result>> queued;
        const auto collect = [&](Result result) {
            if (!result.preview.empty()) encoder.submit(std::move(result.preview), result.joints, result.found);
            if (record)
            {
                processing_times.push_back(result.processing_ms);
                detections += result.found;
                shoulders_and_nose += result.usable;
                if (streaming)
                {
                    ++pose_frames;
                    pose_detected += result.found;
                    if (result.usable)
                    {
                        head_height.push_back(result.head_height);
                        head_offset.push_back(result.head_offset);
                        shoulder_tilt.push_back(result.shoulder_tilt);
                    }
                    if (pose_frames == 8)
                        publish_pose();
                }
            }
        };
        const auto drain_one = [&] {
            collect(queued.front().get());
            queued.pop_front();
        };
        for (int index = 0; index < count; ++index)
        {
            if (queued.size() == unsigned(workers))
                drain_one();
            if (workers == 1) pin_cores(4, 5);
            if (camera && (!capture.read(frame) || frame.empty()))
                throw std::runtime_error("Camera dropped or refused a frame");
            // Capture an unannotated camera frame before inference/drawing. Keep
            // its transport separate from the skeleton preview; never draw into it.
            if (streaming && !metadata_sent)
            {
                std::lock_guard<std::mutex> guard(output_mutex);
                std::cout << "{\"capture_width\":" << frame.cols << ",\"capture_height\":" << frame.rows
                          << ",\"input_width\":" << width << ",\"input_height\":" << height
                          << ",\"jpeg_quality\":" << quality << '}' << std::endl;
                metadata_sent = true;
            }
            const bool preview = streaming && ms(last_preview, Clock::now()) >= 1000.0 / preview_fps;
            if (preview) last_preview = Clock::now();
            // Drawing must never mutate the camera original or a shared test image.
            cv::Mat pixels = preview || (camera && workers > 1) ? frame.clone() : frame;
            if (workers == 1)
                collect(predict(pixels, 0, preview));
            else
                queued.push_back(std::async(std::launch::async, predict,
                                            pixels, index % workers, preview));
        }
        while (!queued.empty())
            drain_one();
    };
    run(12, false);
    encoder.flush();
    if (!frames)
    {
        for (;;)
        {
            const int window = 32;
            shoulders_and_nose = detections = 0;
            processing_times.clear();
            const unsigned preview_before = encoder.count();
            const auto start = Clock::now();
            run(window, true);
            std::lock_guard<std::mutex> guard(output_mutex);
            std::cout << std::fixed << std::setprecision(2)
                      << "{\"fps\":" << window * 1000 / ms(start, Clock::now())
                      << ",\"preview_fps\":" << (encoder.count() - preview_before) * 1000 / ms(start, Clock::now()) << '}' << std::endl;
        }
    }
    const auto start = Clock::now();
    const unsigned preview_before = encoder.count();
    run(frames, true);
    encoder.finish();
    const double elapsed = ms(start, Clock::now());
    std::sort(processing_times.begin(), processing_times.end());
    double total_processing = 0;
    for (double value : processing_times)
        total_processing += value;

    std::cout << std::fixed << std::setprecision(2)
              << "input=" << width << 'x' << height << " threads=" << threads
              << " workers=" << workers
              << " source=" << (camera ? "camera" : "image")
              << " captured=" << frame.cols << 'x' << frame.rows
              << " camera_mode_fps=" << (camera ? capture.get(cv::CAP_PROP_FPS) : 0)
              << " frames=" << frames << " fps=" << frames * 1000 / elapsed
              << " preview_frames=" << encoder.count() - preview_before
              << " processing_avg_ms=" << total_processing / frames
              << " processing_p95_ms=" << processing_times[(frames - 1) * 95 / 100]
              << " detected=" << detections << " usable_head_shoulders=" << shoulders_and_nose << '\n';
}
catch (const std::exception& error)
{
    std::cerr << error.what() << '\n';
    return 1;
}
