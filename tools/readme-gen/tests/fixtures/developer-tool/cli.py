import argparse
import os

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit")
    return os.getenv("PACKCHECK_LIMIT", "1024")
