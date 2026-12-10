<?php

declare(strict_types=1);

namespace App\Fiscal\Danfe;

use NFePHP\DA\NFe\Danfe;

/**
 * DANFE (NF-e) com o nome fantasia em destaque no quadro do emitente e a razão social logo abaixo.
 * Ligado por emitente (danfe_fantasia no cadastro do motor); os demais usam o Danfe padrão.
 */
final class DanfeComFantasia extends Danfe
{
    protected function header($x = 0, $y = 0, $pag = '1', $totPag = '1')
    {
        $originais = NomeFantasia::aplicar($this->emit, $this->enderEmit, true);
        try {
            return parent::header($x, $y, $pag, $totPag);
        } finally {
            NomeFantasia::restaurar($originais);
        }
    }
}
