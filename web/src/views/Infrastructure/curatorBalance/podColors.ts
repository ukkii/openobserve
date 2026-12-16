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

import { raw, type I18nText } from "@/types/i18n";

const SERIES_TOKENS = 11;

/** The dashboard series token a pod takes, by its position in the sorted pod list. */
export const podColorToken = (index: number): `--${string}` =>
  `--color-chart-series-${(index % SERIES_TOKENS) + 1}`;

export const formatShare = (share: number): I18nText => raw(`${Math.round(share * 100)}%`);
