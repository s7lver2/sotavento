cmake_minimum_required(VERSION 3.24)
project(sotavento_smoke LANGUAGES CXX CUDA)
set(CMAKE_CUDA_ARCHITECTURES native)
add_executable(smoke main.cu)
