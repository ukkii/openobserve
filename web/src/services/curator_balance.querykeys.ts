// Copyright 2026 OpenObserve Inc.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.

import { orgKey } from "@/composables/query/keys";

export const curatorBalanceKeys = {
  all: (org: string) => orgKey(org, "curatorBalance"),
  minutes: (org: string, start: number, end: number) =>
    orgKey(org, "curatorBalance", "minutes", start, end),
  matrix: (org: string, start: number, end: number) =>
    orgKey(org, "curatorBalance", "matrix", start, end),
  matrixChunk: (org: string, start: number, end: number) =>
    orgKey(org, "curatorBalance", "matrixChunk", start, end),
  replicas: (org: string, end: number) => orgKey(org, "curatorBalance", "replicas", end),
};
